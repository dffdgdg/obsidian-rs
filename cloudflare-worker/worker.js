/**
 * Optional Cloudflare Worker companion for Obsidian RS (Free Tier).
 *
 * Features:
 *   - GET  /health                  Health check
 *   - GET  /ics-proxy?url=...       CORS-enabled proxy for external .ics calendars
 *   - PUT  /calendar/snapshot       Upload sanitized friend schedules snapshot (requires ACCESS_KEY)
 *   - GET  /calendar/guest          Read-only sanitized guest calendar JSON
 *   - POST /telegram/digest         Trigger Telegram morning digest manually (requires ACCESS_KEY)
 *   - scheduled()                   Cron Trigger for automatic morning Telegram digest
 */

function corsHeaders(env) {
  return {
    'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization'
  };
}

function jsonResp(data, status = 200, env = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(env)
    }
  });
}

function checkAccess(request, url, env) {
  if (!env.ACCESS_KEY) return true;
  const auth = request.headers.get('Authorization') || '';
  if (auth === `Bearer ${env.ACCESS_KEY}`) return true;
  if (url.searchParams.get('key') === env.ACCESS_KEY) return true;
  return false;
}

function isDisallowedHost(hostname) {
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '::1' || h === '[::1]') return true;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(h)) return true;
  return false;
}

function sanitizeFriendForGuest(f) {
  return {
    id: f.id,
    name: f.name,
    is_self: Boolean(f.is_self),
    color: f.color,
    emoji: f.emoji,
    group: f.group,
    work_label: f.work_label,
    tz_offset_minutes: f.tz_offset_minutes ?? null,
    rules: Array.isArray(f.rules) ? f.rules : [],
    events: Array.isArray(f.events)
      ? f.events.map((ev) => ({
          id: ev.id,
          title: ev.title,
          start: ev.start,
          end: ev.end,
          all_day: Boolean(ev.all_day),
          status: ev.status || 'busy',
          source: ev.source || 'manual',
          recurrence: ev.recurrence || null
        }))
      : [],
    updated_at: f.updated_at || Date.now()
  };
}

async function handleIcsProxy(request, url, env) {
  if (!checkAccess(request, url, env)) {
    return jsonResp({ error: 'unauthorized' }, 401, env);
  }
  const rawUrl = (url.searchParams.get('url') || '').trim();
  if (!rawUrl) {
    return jsonResp({ error: 'missing url parameter' }, 400, env);
  }
  const normalized = rawUrl.replace(/^webcal:\/\//i, 'https://');
  let target;
  try {
    target = new URL(normalized);
  } catch {
    return jsonResp({ error: 'invalid url' }, 400, env);
  }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') {
    return jsonResp({ error: 'unsupported protocol' }, 400, env);
  }
  if (isDisallowedHost(target.hostname)) {
    return jsonResp({ error: 'blocked host' }, 403, env);
  }

  const upstream = await fetch(target.toString(), {
    headers: { 'User-Agent': 'ObsidianRS-ICS-Proxy/1.0' }
  });
  if (!upstream.ok) {
    return jsonResp({ error: `upstream HTTP ${upstream.status}` }, upstream.status, env);
  }
  const body = await upstream.text();
  if (!body.includes('BEGIN:VCALENDAR')) {
    return jsonResp({ error: 'upstream response is not an iCalendar feed' }, 422, env);
  }
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Cache-Control': 'public, max-age=900',
      ...corsHeaders(env)
    }
  });
}

async function sendTelegramDigest(env, customText = null) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    return { sent: false, reason: 'missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID' };
  }
  let text = customText;
  if (!text && env.CAL_KV) {
    text = await env.CAL_KV.get('digest_text');
  }
  if (!text) {
    const today = new Date().toISOString().slice(0, 10);
    text = `Obsidian RS (${today}): доброе утро! Проверьте планы и свободные окна друзей.`;
  }
  const resp = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: env.TELEGRAM_CHAT_ID,
      text
    })
  });
  return { sent: resp.ok, status: resp.status };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }

    if (url.pathname === '/health') {
      return jsonResp({ ok: true, service: 'obsidian-rs-worker' }, 200, env);
    }

    if (url.pathname === '/ics-proxy' && request.method === 'GET') {
      return handleIcsProxy(request, url, env);
    }

    if (url.pathname === '/calendar/snapshot' && request.method === 'PUT') {
      if (!checkAccess(request, url, env)) {
        return jsonResp({ error: 'unauthorized' }, 401, env);
      }
      if (!env.CAL_KV) {
        return jsonResp({ error: 'CAL_KV binding not configured' }, 501, env);
      }
      const payload = await request.json();
      const friends = Array.isArray(payload.friends)
        ? payload.friends.map(sanitizeFriendForGuest)
        : [];
      await env.CAL_KV.put('guest_friends', JSON.stringify(friends));
      if (typeof payload.digest_text === 'string' && payload.digest_text.trim()) {
        await env.CAL_KV.put('digest_text', payload.digest_text.trim());
      }
      return jsonResp({ ok: true, count: friends.length }, 200, env);
    }

    if (url.pathname === '/calendar/guest' && request.method === 'GET') {
      if (!env.CAL_KV) {
        return jsonResp({ friends: [] }, 200, env);
      }
      const raw = await env.CAL_KV.get('guest_friends');
      return jsonResp({ friends: raw ? JSON.parse(raw) : [] }, 200, env);
    }

    if (url.pathname === '/telegram/digest' && request.method === 'POST') {
      if (!checkAccess(request, url, env)) {
        return jsonResp({ error: 'unauthorized' }, 401, env);
      }
      let customText = null;
      try {
        const body = await request.json();
        if (typeof body?.text === 'string') customText = body.text;
      } catch {}
      const res = await sendTelegramDigest(env, customText);
      return jsonResp(res, res.sent ? 200 : 400, env);
    }

    return jsonResp({ error: 'not found' }, 404, env);
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil(sendTelegramDigest(env, null));
  }
};
