window.ObsCalendar = (() => {
  let profiles = [];
  let nowStatuses = [];
  let selectedDate = toYmd(new Date());
  let calScale = 'month'; // 'month' | 'week'
  let tlMode = 'day'; // 'day' | 'week'
  let tlGroupFilter = 'all'; // 'all' | 'me' | <group>
  let agendaFriendsFilter = 'all'; // 'all' | 'free' | 'busy'
  let monthCursor = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  let editingRules = [];
  let editingEvents = [];
  let notifyEnabled = localStorage.getItem('obs_cal_notify') === '1';
  const notifiedKeys = new Set();

  const esc = (s) => (window.ObsMarkdown?.escHtml ? window.ObsMarkdown.escHtml(s ?? '') : String(s ?? ''));

  function toYmd(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function parseYmd(ymd) {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function addDaysYmd(ymd, delta) {
    const dt = parseYmd(ymd);
    dt.setDate(dt.getDate() + delta);
    return toYmd(dt);
  }

  function parseHhmm(s) {
    if (!s) return null;
    if (s.trim() === '24:00') return 1440;
    const [h, m] = s.trim().split(':').map(Number);
    if (Number.isNaN(h) || Number.isNaN(m)) return null;
    return h * 60 + m;
  }

  function fmtHhmm(mins) {
    if (mins >= 1440) return '24:00';
    return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
  }

  function statusPriority(st) {
    if (st === 'free') return 4;
    if (st === 'busy') return 3;
    if (st === 'sleep') return 2;
    return 1;
  }

  function statusLabelRu(st) {
    if (st === 'free') return 'Свободен';
    if (st === 'sleep') return 'Отдых / Сон';
    if (st === 'tentative') return 'Под вопросом';
    return 'Занят';
  }

  function formatDurationShort(mins) {
    if (mins === null || mins === undefined) return '';
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h > 0 && m > 0) return `через ${h}ч ${m}м`;
    if (h > 0) return `через ${h}ч`;
    return `через ${m}м`;
  }

  function isSelfProfile(p) {
    return Boolean(p && (p.is_self || p.id === 'me'));
  }

  function getSelfProfile() {
    return profiles.find(isSelfProfile) || {
      id: 'me',
      name: 'Я (Мои планы)',
      is_self: true,
      color: '#8b5cf6',
      emoji: 'Я',
      group: 'Личное',
      work_label: 'Личные события',
      rules: [],
      events: [],
      ics_urls: []
    };
  }

  function getFriendsOnly() {
    return profiles.filter((p) => !isSelfProfile(p));
  }

  // --- Client-side mirror of Rust Schedule Engine (for 100% offline support) ---
  function ruleRangesForDate(rule, ymd) {
    if (rule.valid_from && ymd < rule.valid_from) return [];
    if (rule.valid_until && ymd > rule.valid_until) return [];

    if (rule.type === 'weekly') {
      const jsDow = parseYmd(ymd).getDay();
      const isoDow = jsDow === 0 ? 7 : jsDow;
      if (!(rule.days || []).includes(isoDow)) return [];
      return (rule.ranges || []).map((r) => ({
        ...r,
        label: r.label || rule.name || 'Работа',
        _source: 'weekly'
      }));
    }

    if (rule.type === 'cycle' && rule.pattern && rule.pattern.length > 0 && rule.anchor_date) {
      const [ay, am, ad] = rule.anchor_date.split('-').map(Number);
      const [y, m, d] = ymd.split('-').map(Number);
      const diff = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ay, am - 1, ad)) / 86400000);
      const len = rule.pattern.length;
      const idx = ((diff % len) + len) % len;
      const tmpl = rule.pattern[idx];
      return (tmpl.ranges || []).map((r) => ({
        ...r,
        label: r.label || tmpl.label || rule.name || 'Смена',
        _source: 'cycle'
      }));
    }
    return [];
  }

  function fmtTzBadge(tzOffsetMin) {
    if (tzOffsetMin === null || tzOffsetMin === undefined) return '';
    const localOff = -new Date().getTimezoneOffset();
    if (Number(tzOffsetMin) === localOff) return '';
    const hrs = Number(tzOffsetMin) / 60;
    const sign = hrs >= 0 ? '+' : '−';
    const absH = Math.abs(hrs);
    const lbl = Number.isInteger(absH) ? `${absH}` : absH.toFixed(1);
    return `<span class="tz-pill">UTC${sign}${lbl}</span>`;
  }

  function lastDayOfMonth(year, month1) {
    return new Date(year, month1, 0).getDate();
  }

  function recurrenceLabelRu(rec) {
    if (!rec || !rec.freq) return '';
    const map = {
      daily: 'Ежедневно',
      weekly: 'Еженедельно',
      weekdays: 'По будням',
      monthly: 'Ежемесячно',
      yearly: 'Ежегодно'
    };
    const base = map[rec.freq] || rec.freq;
    return rec.until ? `${base} до ${rec.until}` : base;
  }

  function eventOccursOnDate(originYmd, candYmd, rec) {
    if (!rec || !rec.freq) return false;
    if (candYmd < originYmd) return false;
    const until = rec.until ? String(rec.until).slice(0, 10) : '';
    if (until && candYmd > until) return false;
    const interval = Math.max(1, Number(rec.interval || 1));

    const [oy, om, od] = originYmd.split('-').map(Number);
    const [cy, cm, cd] = candYmd.split('-').map(Number);
    const oUtc = Date.UTC(oy, om - 1, od);
    const cUtc = Date.UTC(cy, cm - 1, cd);
    const diffDays = Math.round((cUtc - oUtc) / 86400000);

    if (rec.freq === 'daily') return diffDays % interval === 0;
    if (rec.freq === 'weekly') return diffDays % (7 * interval) === 0;
    if (rec.freq === 'weekdays') {
      const jsDow = new Date(cUtc).getUTCDay();
      const isoDow = jsDow === 0 ? 7 : jsDow;
      if (isoDow < 1 || isoDow > 5) return false;
      if (interval === 1) return true;
      const oJsDow = new Date(oUtc).getUTCDay();
      const oIso = oJsDow === 0 ? 7 : oJsDow;
      const oMon = oUtc - (oIso - 1) * 86400000;
      const cMon = cUtc - (isoDow - 1) * 86400000;
      const weeks = Math.round((cMon - oMon) / (7 * 86400000));
      return weeks >= 0 && weeks % interval === 0;
    }
    if (rec.freq === 'monthly') {
      const monthsDiff = (cy - oy) * 12 + (cm - om);
      if (monthsDiff < 0 || monthsDiff % interval !== 0) return false;
      const targetDay = Math.min(od, lastDayOfMonth(cy, cm));
      return cd === targetDay;
    }
    if (rec.freq === 'yearly') {
      const yearsDiff = cy - oy;
      if (yearsDiff < 0 || yearsDiff % interval !== 0) return false;
      if (cm !== om) return false;
      const targetDay = Math.min(od, lastDayOfMonth(cy, cm));
      return cd === targetDay;
    }
    return false;
  }

  function parseEventBoundsLocal(ev) {
    if (ev.all_day) {
      const [sy, sm, sd] = ev.start.slice(0, 10).split('-').map(Number);
      const [ey, em, ed] = ev.end.slice(0, 10).split('-').map(Number);
      const evS = new Date(sy, sm - 1, sd, 0, 0, 0).getTime();
      const evE = new Date(ey, em - 1, ed + 1, 0, 0, 0).getTime();
      if (Number.isNaN(evS) || Number.isNaN(evE)) return null;
      return [evS, evE <= evS ? new Date(sy, sm - 1, sd + 1, 0, 0, 0).getTime() : evE];
    }
    const evS = new Date(ev.start).getTime();
    const evE = new Date(ev.end).getTime();
    if (Number.isNaN(evS) || Number.isNaN(evE) || evE <= evS) return null;
    return [evS, evE];
  }

  function eventMatchesDate(ev, targetYmd) {
    const s = (ev.start || '').slice(0, 10);
    const e = (ev.end || s).slice(0, 10);
    if (!s) return false;
    if (!ev.recurrence?.freq) {
      return targetYmd >= s && targetYmd <= e;
    }
    const bounds = parseEventBoundsLocal(ev);
    const spanDays = bounds ? Math.min(7, Math.max(0, Math.floor((bounds[1] - bounds[0] - 1) / 86400000))) : 0;
    for (let back = 0; back <= spanDays; back++) {
      if (eventOccursOnDate(s, addDaysYmd(targetYmd, -back), ev.recurrence)) return true;
    }
    return false;
  }

  function resolveFriendDayLocal(friend, ymd) {
    const raw = [];
    const localOff = -new Date().getTimezoneOffset();
    const shift =
      friend.tz_offset_minutes !== null && friend.tz_offset_minutes !== undefined
        ? localOff - Number(friend.tz_offset_minutes)
        : 0;

    if (shift === 0) {
      const prevYmd = addDaysYmd(ymd, -1);

      for (const rule of friend.rules || []) {
        for (const r of ruleRangesForDate(rule, prevYmd)) {
          const s = parseHhmm(r.start);
          const e = parseHhmm(r.end);
          if (s !== null && e !== null && e <= s && e > 0) {
            raw.push({
              start_min: 0,
              end_min: e,
              status: r.status || 'busy',
              label: r.label || 'Смена',
              source: r._source,
              is_event: false
            });
          }
        }
        for (const r of ruleRangesForDate(rule, ymd)) {
          const s = parseHhmm(r.start);
          const e = parseHhmm(r.end);
          if (s !== null && e !== null) {
            const endToday = e <= s ? 1440 : e;
            if (endToday > s) {
              raw.push({
                start_min: s,
                end_min: endToday,
                status: r.status || 'busy',
                label: r.label || 'Работа',
                source: r._source,
                is_event: false
              });
            }
          }
        }
      }
    } else {
      for (let dOffset = -2; dOffset <= 2; dOffset++) {
        const origYmd = addDaysYmd(ymd, dOffset);
        const origBase = dOffset * 1440;
        for (const rule of friend.rules || []) {
          for (const r of ruleRangesForDate(rule, origYmd)) {
            const s = parseHhmm(r.start);
            const e = parseHhmm(r.end);
            if (s === null || e === null) continue;
            const endRel = e <= s ? 1440 + e : e;
            const cs = Math.max(0, origBase + s + shift);
            const ce = Math.min(1440, origBase + endRel + shift);
            if (ce > cs) {
              raw.push({
                start_min: cs,
                end_min: ce,
                status: r.status || 'busy',
                label: r.label || 'Работа',
                source: r._source,
                is_event: false
              });
            }
          }
        }
      }
    }

    const [y, m, d] = ymd.split('-').map(Number);
    const dayStart = new Date(y, m - 1, d, 0, 0, 0).getTime();
    const dayEnd = new Date(y, m - 1, d + 1, 0, 0, 0).getTime();

    for (const ev of friend.events || []) {
      const bounds = parseEventBoundsLocal(ev);
      if (!bounds) continue;
      const [evS, evE] = bounds;
      const pushClipped = (occS, occE) => {
        if (occE <= dayStart || occS >= dayEnd) return;
        const cs = Math.max(occS, dayStart);
        const ce = Math.min(occE, dayEnd);
        const sMin = Math.round((cs - dayStart) / 60000);
        const eMin = Math.round((ce - dayStart) / 60000);
        if (eMin > sMin) {
          raw.push({
            start_min: sMin,
            end_min: eMin,
            status: ev.status || 'busy',
            label: ev.title,
            source: ev.source || 'manual',
            is_event: true
          });
        }
      };

      if (ev.recurrence?.freq) {
        const originYmd = ev.start.slice(0, 10);
        const sDt = new Date(evS);
        const durMs = evE - evS;
        const spanDays = Math.min(7, Math.max(0, Math.floor((durMs - 1) / 86400000)));
        for (let back = 0; back <= spanDays; back++) {
          const candYmd = addDaysYmd(ymd, -back);
          if (eventOccursOnDate(originYmd, candYmd, ev.recurrence)) {
            const [cy, cm, cd] = candYmd.split('-').map(Number);
            const occS = new Date(cy, cm - 1, cd, sDt.getHours(), sDt.getMinutes(), sDt.getSeconds()).getTime();
            pushClipped(occS, occS + durMs);
          }
        }
      } else {
        pushClipped(evS, evE);
      }
    }

    const pts = Array.from(new Set([0, 1440, ...raw.flatMap((r) => [r.start_min, r.end_min])])).sort(
      (a, b) => a - b
    );
    const intervals = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const s = pts[i];
      const e = pts[i + 1];
      if (e <= s) continue;
      const covering = raw.filter((r) => r.start_min <= s && r.end_min >= e);
      if (covering.length === 0) continue;
      covering.sort(
        (a, b) => statusPriority(b.status) - statusPriority(a.status) || Number(b.is_event) - Number(a.is_event)
      );
      const w = covering[0];
      const last = intervals[intervals.length - 1];
      if (last && last.end_minute === s && last.status === w.status && last.label === w.label) {
        last.end_minute = e;
        last.end_time = fmtHhmm(e);
      } else {
        intervals.push({
          start_minute: s,
          end_minute: e,
          start_time: fmtHhmm(s),
          end_time: fmtHhmm(e),
          status: w.status,
          label: w.label,
          source: w.source
        });
      }
    }

    const busy_minutes = intervals
      .filter((iv) => iv.status !== 'free')
      .reduce((acc, iv) => acc + (iv.end_minute - iv.start_minute), 0);

    return {
      friend_id: friend.id,
      friend_name: friend.name,
      is_self: isSelfProfile(friend),
      color: friend.color,
      emoji: friend.emoji,
      group: friend.group,
      work_label: friend.work_label,
      date: ymd,
      intervals,
      busy_minutes,
      free_minutes: 1440 - busy_minutes
    };
  }

  function computeNowLocal() {
    const now = new Date();
    const today = toYmd(now);
    const tomorrow = addDaysYmd(today, 1);
    const nowMin = now.getHours() * 60 + now.getMinutes();

    return profiles.map((f) => {
      const d0 = resolveFriendDayLocal(f, today);
      const d1 = resolveFriendDayLocal(f, tomorrow);
      const active = d0.intervals.find((iv) => iv.start_minute <= nowMin && nowMin < iv.end_minute);

      if (active && active.status !== 'free') {
        let until = active.end_minute;
        for (const iv of d0.intervals) {
          if (iv.start_minute === until && iv.status !== 'free') until = iv.end_minute;
        }
        return {
          friend_id: f.id,
          name: f.name,
          is_self: isSelfProfile(f),
          color: f.color,
          emoji: f.emoji,
          group: f.group,
          work_label: f.work_label,
          current_status: active.status,
          is_free_now: false,
          current_label: active.label,
          status_until: fmtHhmm(until),
          next_change_in_minutes: until - nowMin,
          today_intervals: d0.intervals
        };
      }

      const nextBusy = d0.intervals.find((iv) => iv.start_minute > nowMin && iv.status !== 'free');
      const nextTm = d1.intervals.find((iv) => iv.status !== 'free');
      return {
        friend_id: f.id,
        name: f.name,
        is_self: isSelfProfile(f),
        color: f.color,
        emoji: f.emoji,
        group: f.group,
        work_label: f.work_label,
        current_status: 'free',
        is_free_now: true,
        current_label: active ? active.label : 'Свободен',
        status_until: nextBusy ? nextBusy.start_time : nextTm ? `завтра ${nextTm.start_time}` : null,
        next_change_in_minutes: nextBusy ? nextBusy.start_minute - nowMin : null,
        today_intervals: d0.intervals
      };
    });
  }

  function computeFreeSlotsForDay(peopleList, ymd, winStartStr = '08:00', winEndStr = '23:30', minDur = 60) {
    const ws = parseHhmm(winStartStr) ?? 480;
    const we = parseHhmm(winEndStr) ?? 1410;
    const spans = [];
    for (const p of peopleList) {
      for (const iv of resolveFriendDayLocal(p, ymd).intervals) {
        if (iv.status === 'free') continue;
        const s = Math.max(iv.start_minute, ws);
        const e = Math.min(iv.end_minute, we);
        if (e > s) spans.push([s, e]);
      }
    }
    spans.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const sp of spans) {
      if (merged.length && sp[0] <= merged[merged.length - 1][1]) {
        merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], sp[1]);
      } else {
        merged.push([...sp]);
      }
    }
    const slots = [];
    let c = ws;
    for (const [bs, be] of merged) {
      if (bs - c >= minDur) {
        slots.push({ date: ymd, start_time: fmtHhmm(c), end_time: fmtHhmm(bs), duration_minutes: bs - c });
      }
      c = Math.max(c, be);
    }
    if (we - c >= minDur) {
      slots.push({ date: ymd, start_time: fmtHhmm(c), end_time: fmtHhmm(we), duration_minutes: we - c });
    }
    return slots;
  }

  async function refreshData() {
    try {
      profiles = await window.ObsSync.apiFetch('/api/friends');
      await window.ObsDB.replaceAllFriends(profiles);
      nowStatuses = await window.ObsSync.apiFetch('/api/calendar/now');
    } catch {
      profiles = await window.ObsDB.getAllFriends();
      nowStatuses = computeNowLocal();
    }
    renderAllViews();
    checkCalendarNotifications();
  }

  function renderAllViews() {
    updateClock();
    populateFriendSelectors();
    renderDatesGrid();
    renderSelectedAgenda();
    renderDayTimeline();
    renderSidebarNow();
    renderFriendsManager();
  }

  function updateClock() {
    const el = document.getElementById('cal-now-clock');
    if (el) {
      const now = new Date();
      el.textContent = now.toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'short' }) +
        ' • ' + now.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    }
  }

  // --- Sidebar "Кто свободен сейчас" ---
  function renderSidebarNow() {
    const box = document.getElementById('sidebar-friends-now');
    if (!box) return;
    const friendsNow = nowStatuses.filter((s) => !s.is_self && s.friend_id !== 'me');
    if (friendsNow.length === 0) {
      box.innerHTML = '<div class="muted">Добавьте друзей во вкладке Календарь.</div>';
      return;
    }
    box.innerHTML = friendsNow
      .map(
        (s) => `
      <div class="sidebar-friend-item" data-jump-friend="${esc(s.friend_id)}">
        <div>
          <div style="font-weight:600;font-size:13px;">${esc(s.emoji)} ${esc(s.name)}</div>
          <div class="muted" style="font-size:11px;">${esc(s.current_label)}${s.status_until ? ` до ${esc(s.status_until)}` : ''}</div>
        </div>
        <span class="status-badge ${s.is_free_now ? 'free' : s.current_status}">${
          s.is_free_now ? 'Своб.' : 'Занят'
        }</span>
      </div>`
      )
      .join('');
  }

  // --- TAB 1 LEFT: REAL DATES CALENDAR GRID (MONTH & WEEK) ---
  async function renderDatesGrid() {
    const grid = document.getElementById('cal-dates-grid');
    const periodLabel = document.getElementById('cal-period-label');
    if (!grid || !periodLabel) return;

    let gridStart;
    let totalCells;
    const activeMonth = monthCursor.getMonth();

    if (calScale === 'week') {
      const selDt = parseYmd(selectedDate);
      const offset = (selDt.getDay() + 6) % 7;
      gridStart = new Date(selDt.getFullYear(), selDt.getMonth(), selDt.getDate() - offset);
      totalCells = 7;
      const weekEnd = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + 6);
      periodLabel.textContent = `${gridStart.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })} — ${weekEnd.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' })}`;
    } else {
      const y = monthCursor.getFullYear();
      const m = monthCursor.getMonth();
      periodLabel.textContent = monthCursor.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' });
      const firstDay = new Date(y, m, 1);
      const startOffset = (firstDay.getDay() + 6) % 7;
      gridStart = new Date(y, m, 1 - startOffset);
      totalCells = 42;
    }

    const startYmd = toYmd(gridStart);
    const filterVal = document.getElementById('cal-person-filter')?.value || '';

    const daysMap = new Map();
    try {
      const res = await window.ObsSync.apiFetch(`/api/calendar/timeline?start_date=${startYmd}&days=${totalCells}`);
      for (const d of res.days || []) daysMap.set(d.date, d.friends);
    } catch {
      for (let i = 0; i < totalCells; i++) {
        const cur = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
        const ymd = toYmd(cur);
        daysMap.set(ymd, profiles.map((p) => resolveFriendDayLocal(p, ymd)));
      }
    }

    const todayYmd = toYmd(new Date());
    const dows = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
    const cells = dows.map((d, idx) => `<div class="month-dow ${idx >= 5 ? 'weekend-dow' : ''}">${d}</div>`);

    for (let i = 0; i < totalCells; i++) {
      const cur = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
      const ymd = toYmd(cur);
      const isOutside = calScale === 'month' && cur.getMonth() !== activeMonth;
      const isToday = ymd === todayYmd;
      const isSelected = ymd === selectedDate;
      const isWeekend = cur.getDay() === 0 || cur.getDay() === 6;
      const scheds = daysMap.get(ymd) || [];

      const chips = [];
      const dots = [];
      const selfSched = scheds.find((s) => s.is_self || s.friend_id === 'me');
      const friendScheds = scheds.filter((s) => !s.is_self && s.friend_id !== 'me');

      if (filterVal === '__me__') {
        if (selfSched) {
          for (const iv of selfSched.intervals || []) {
            if (iv.status === 'free') continue;
            chips.push(`<div class="cell-chip self" title="${esc(iv.start_time)}–${esc(iv.end_time)} ${esc(iv.label)}">${esc(iv.start_time)} ${esc(iv.label)}</div>`);
            dots.push('<span class="cell-dot" style="background:var(--accent)"></span>');
          }
        }
      } else if (filterVal) {
        const f = scheds.find((s) => s.friend_id === filterVal);
        if (f) {
          const nonFree = (f.intervals || []).filter((iv) => iv.status !== 'free');
          if (nonFree.length === 0) {
            chips.push(`<div class="cell-chip free">Выходной</div>`);
            dots.push('<span class="cell-dot" style="background:var(--green)"></span>');
          } else {
            for (const iv of nonFree) {
              chips.push(`<div class="cell-chip busy" style="border-left-color:${esc(f.color)}" title="${esc(iv.label)}">${esc(iv.start_time)}–${esc(iv.end_time)} ${esc(iv.label)}</div>`);
              dots.push(`<span class="cell-dot" style="background:${esc(f.color)}"></span>`);
            }
          }
        }
      } else {
        if (selfSched) {
          const myBlocks = (selfSched.intervals || []).filter((iv) => iv.status !== 'free');
          for (const iv of myBlocks.slice(0, 2)) {
            chips.push(`<div class="cell-chip self" title="Моё: ${esc(iv.start_time)} ${esc(iv.label)}">${esc(iv.start_time)} ${esc(iv.label)}</div>`);
            dots.push('<span class="cell-dot" style="background:var(--accent)"></span>');
          }
        }
        const workingFriends = friendScheds.filter((f) => f.busy_minutes > 0);
        const maxFriendChips = calScale === 'week' ? 8 : 3;
        for (const f of workingFriends.slice(0, maxFriendChips)) {
          const firstIv = (f.intervals || []).find((iv) => iv.status !== 'free');
          const tRange = firstIv ? `${firstIv.start_time.slice(0, 5)}` : '';
          chips.push(
            `<div class="cell-chip busy" style="border-left-color:${esc(f.color)}" title="${esc(f.friend_name)}: ${esc(firstIv?.label || 'Работа')}">${esc(f.emoji || f.friend_name[0])} ${esc(tRange)} ${esc(f.friend_name.split(' ')[0])}</div>`
          );
          dots.push(`<span class="cell-dot" style="background:${esc(f.color)}"></span>`);
        }
        if (workingFriends.length > maxFriendChips) {
          chips.push(`<div class="muted" style="font-size:10px;">+${workingFriends.length - maxFriendChips} ещё</div>`);
        }
        const freeFriends = friendScheds.length - workingFriends.length;
        if (friendScheds.length > 0 && freeFriends > 0 && calScale === 'week') {
          chips.push(`<div class="cell-chip free">Свободны весь день: ${freeFriends}</div>`);
        }
      }

      cells.push(`
        <div class="month-cell ${calScale === 'week' ? 'week-mode' : ''} ${isWeekend ? 'weekend' : ''} ${isOutside ? 'outside' : ''} ${isToday ? 'today' : ''} ${isSelected ? 'selected' : ''}" data-cal-date="${ymd}">
          <div class="month-day-num">
            <span>${cur.getDate()}</span>
            ${isToday ? '<span class="cell-today-pill">сегодня</span>' : ''}
            <button type="button" class="cell-add-btn" data-plan-date="${ymd}" title="Запланировать на эту дату">+</button>
          </div>
          <div class="cell-chips-desktop">${chips.join('')}</div>
          <div class="cell-dots-mobile">${dots.join('')}</div>
        </div>
      `);
    }

    grid.innerHTML = cells.join('');
  }

  // --- TAB 1 RIGHT: AGENDA FOR SELECTED DATE / TODAY ---
  async function renderSelectedAgenda() {
    const titleEl = document.getElementById('agenda-date-title');
    const subEl = document.getElementById('agenda-date-sub');
    const myBox = document.getElementById('agenda-my-events');
    const tasksBox = document.getElementById('agenda-daily-tasks');
    const friendsBox = document.getElementById('agenda-friends-list');
    const freeCountEl = document.getElementById('agenda-free-count');
    const mutualDayEl = document.getElementById('agenda-mutual-day');

    const dt = parseYmd(selectedDate);
    const todayYmd = toYmd(new Date());
    const tomorrowYmd = addDaysYmd(todayYmd, 1);
    const yesterdayYmd = addDaysYmd(todayYmd, -1);

    let relLabel = '';
    if (selectedDate === todayYmd) relLabel = 'Сегодня';
    else if (selectedDate === tomorrowYmd) relLabel = 'Завтра';
    else if (selectedDate === yesterdayYmd) relLabel = 'Вчера';

    if (titleEl) {
      titleEl.textContent = dt.toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });
    }
    if (subEl) {
      subEl.textContent = relLabel ? `${relLabel} • ${selectedDate}` : selectedDate;
    }

    // 1. My personal plans & events on selectedDate
    const me = getSelfProfile();
    const myDay = resolveFriendDayLocal(me, selectedDate);
    const myEventsOnDay = (me.events || []).filter((ev) => eventMatchesDate(ev, selectedDate));

    if (myBox) {
      const items = [];
      for (const ev of myEventsOnDay) {
        const sD = ev.start.slice(0, 10);
        const eD = ev.end.slice(0, 10);
        const timeStr = ev.all_day
          ? sD === eD
            ? 'Весь день'
            : `${sD.slice(5)} → ${eD.slice(5)}`
          : sD === eD
          ? `${ev.start.slice(11, 16)}–${ev.end.slice(11, 16)}`
          : `${sD.slice(5)} ${ev.start.slice(11, 16)} → ${eD.slice(5)} ${ev.end.slice(11, 16)}`;
        const recLbl = recurrenceLabelRu(ev.recurrence);
        const recBadge = recLbl ? ` <span class="rec-pill" title="${esc(recLbl)}">${window.ObsIcons.svg('repeat', 10)} ${esc(recLbl)}</span>` : '';
        items.push(`
          <div class="agenda-item">
            <div class="agenda-item-main">
              <div class="agenda-item-title">${esc(ev.title)}${recBadge}</div>
              <div class="agenda-item-meta">${esc(timeStr)} • ${statusLabelRu(ev.status)}${ev.notes ? ' • ' + esc(ev.notes) : ''}</div>
            </div>
            <button type="button" class="icon-btn danger" data-del-my-ev="${esc(ev.id)}" title="${ev.recurrence?.freq ? 'Удалить всю серию' : 'Удалить событие'}">${window.ObsIcons.svg('trash', 14)}</button>
          </div>
        `);
      }
      // Also any personal schedule rules if the user added shifts to "Я"
      for (const iv of myDay.intervals || []) {
        if (iv.source === 'weekly' || iv.source === 'cycle') {
          items.push(`
            <div class="agenda-item">
              <div class="agenda-item-main">
                <div class="agenda-item-title">${esc(iv.label)}</div>
                <div class="agenda-item-meta">${esc(iv.start_time)}–${esc(iv.end_time)} • Личный график</div>
              </div>
            </div>
          `);
        }
      }
      myBox.innerHTML =
        items.length > 0
          ? items.join('')
          : '<div class="muted">На этот день пока нет личных событий. Нажмите «+ Событие себе».</div>';
    }

    // 1b. Daily Note tasks from Vault (Daily/YYYY-MM-DD.md)
    if (tasksBox) {
      const dailyPath = `Daily/${selectedDate}.md`;
      let doc = null;
      try {
        doc = await window.ObsDB.getNote(dailyPath);
        if (!doc) {
          doc = await window.ObsSync.apiFetch(`/api/notes/item?path=${encodeURIComponent(dailyPath)}`).catch(() => null);
        }
      } catch {}

      if (doc && doc.content) {
        const lines = doc.content.replace(/\r\n/g, '\n').split('\n');
        const taskLines = [];
        lines.forEach((line, idx) => {
          const m = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/);
          if (m) taskLines.push({ idx, done: m[1] !== ' ', text: m[2] });
        });
        if (taskLines.length > 0) {
          tasksBox.innerHTML =
            `<div class="muted" style="font-size:11px;font-weight:700;margin-bottom:2px;">Задачи из заметки ${esc(selectedDate)}:</div>` +
            taskLines
              .map(
                (t) => `
              <label class="agenda-task-row ${t.done ? 'done' : ''}">
                <input type="checkbox" data-daily-task-path="${esc(dailyPath)}" data-daily-task-line="${t.idx}" ${t.done ? 'checked' : ''} />
                <span>${esc(t.text)}</span>
              </label>`
              )
              .join('');
        } else {
          tasksBox.innerHTML = `<div class="muted" style="font-size:12px;">В заметке дня <a href="#" id="link-open-daily-inline" style="color:var(--accent)">${esc(selectedDate)}</a> нет чекбоксов.</div>`;
        }
      } else {
        tasksBox.innerHTML = `<div class="muted" style="font-size:12px;">Заметка дня не создана — <a href="#" id="link-open-daily-inline" style="color:var(--accent)">создать план в Daily/${esc(selectedDate)}</a>.</div>`;
      }
    }

    // 2. Friends & their jobs/shifts on selectedDate
    const friendsList = getFriendsOnly();
    const isToday = selectedDate === todayYmd;
    if (friendsBox) {
      if (friendsList.length === 0) {
        friendsBox.innerHTML = '<div class="muted">Добавьте друзей или коллег кнопкой «+ Человек».</div>';
        if (freeCountEl) freeCountEl.textContent = '';
      } else {
        let freeAllDayOrNow = 0;
        const cards = [];
        for (const f of friendsList) {
          const daySched = resolveFriendDayLocal(f, selectedDate);
          const nonFree = (daySched.intervals || []).filter((iv) => iv.status !== 'free');
          const nowSt = isToday ? nowStatuses.find((s) => s.friend_id === f.id) : null;
          const isFreeState = isToday && nowSt ? nowSt.is_free_now : nonFree.length === 0;
          if (isFreeState) freeAllDayOrNow++;

          if (agendaFriendsFilter === 'free' && !isFreeState) continue;
          if (agendaFriendsFilter === 'busy' && isFreeState) continue;

          let badgeHtml = '';
          if (isToday && nowSt) {
            badgeHtml = `<span class="status-badge ${nowSt.is_free_now ? 'free' : nowSt.current_status}">
              <span class="status-dot"></span> ${
                nowSt.is_free_now
                  ? `Свободен${nowSt.status_until ? ' до ' + esc(nowSt.status_until) : ''}`
                  : `Занят${nowSt.status_until ? ' до ' + esc(nowSt.status_until) : ''}`
              }
            </span>`;
          } else {
            const isDayOff = nonFree.length === 0;
            const busyHrs = (daySched.busy_minutes / 60).toFixed(1).replace(/\.0$/, '');
            badgeHtml = `<span class="status-badge ${isDayOff ? 'free' : 'busy'}">
              ${isDayOff ? 'Выходной' : `Смена ${busyHrs} ч`}
            </span>`;
          }

          const shiftsHtml =
            daySched.intervals.length === 0
              ? '<div class="muted" style="font-size:12px;">Свободен весь день</div>'
              : daySched.intervals
                  .map(
                    (iv) => `
                  <div class="shift-line">
                    <span class="status-badge ${iv.status}" style="padding:1px 6px;font-size:10px;">${statusLabelRu(iv.status)}</span>
                    <span class="shift-time">${esc(iv.start_time)}–${esc(iv.end_time)}</span>
                    <span>${esc(iv.label)}</span>
                  </div>`
                  )
                  .join('');

          cards.push(`
            <div class="agenda-friend-card" style="border-left:3px solid ${esc(f.color)}">
              <div class="now-card-top">
                <div class="friend-id-wrap">
                  <div class="friend-avatar" style="background:${esc(f.color)}22;color:${esc(f.color)};width:28px;height:28px;font-size:13px;font-weight:700;">${esc(f.emoji || f.name[0])}</div>
                  <div>
                    <div class="friend-name" style="font-size:13px;">${esc(f.name)} ${fmtTzBadge(f.tz_offset_minutes)}</div>
                    <div class="friend-sub">${esc(f.work_label || `${(f.rules || []).length} график(ов)`)}</div>
                  </div>
                </div>
                ${badgeHtml}
              </div>
              <div class="agenda-shifts-list">${shiftsHtml}</div>
              <div class="now-card-actions">
                ${nonFree.length > 0 ? `<button type="button" class="btn small" data-quick-dayoff="${esc(f.id)}" title="Пометить выходным на этот день">Отгул 1 клик</button>` : ''}
                <button type="button" class="btn small" data-quick-event="${esc(f.id)}" data-event-date="${selectedDate}">${window.ObsIcons.svg('plus', 12)} Дело</button>
                <button type="button" class="btn small" data-open-person-note="${esc(f.id)}" title="Заметка о человеке в People/">${window.ObsIcons.svg('fileText', 12)}</button>
                <button type="button" class="btn small" data-edit-friend="${esc(f.id)}" title="Настроить работы">${window.ObsIcons.svg('sliders', 12)}</button>
              </div>
            </div>
          `);
        }

        friendsBox.innerHTML =
          cards.length > 0
            ? cards.join('')
            : '<div class="muted">Нет людей в выбранном фильтре.</div>';
        if (freeCountEl) {
          freeCountEl.textContent = isToday
            ? `сейчас свободны ${freeAllDayOrNow}/${friendsList.length}`
            : `выходной у ${freeAllDayOrNow}/${friendsList.length}`;
        }
      }
    }

    // 3. Common free slots for selectedDate
    if (mutualDayEl) {
      const participants = profiles;
      if (participants.length === 0) {
        mutualDayEl.innerHTML = '<div class="muted">Нет данных</div>';
      } else {
        const slots = computeFreeSlotsForDay(participants, selectedDate, '08:00', '23:30', 60);
        if (slots.length === 0) {
          mutualDayEl.innerHTML = '<div class="muted">В этот день нет общего свободного окна от 1 часа.</div>';
        } else {
          mutualDayEl.innerHTML = slots
            .map((s) => {
              const hrs = (s.duration_minutes / 60).toFixed(1).replace(/\.0$/, '');
              return `
                <div class="agenda-item">
                  <div class="agenda-item-main">
                    <div class="agenda-item-title">${s.start_time} – ${s.end_time}</div>
                    <div class="agenda-item-meta">Все свободны (${hrs} ч)</div>
                  </div>
                  <button type="button" class="btn small" data-book-slot="${s.date}" data-book-start="${s.start_time}" data-book-end="${s.end_time}">Запланировать</button>
                </div>`;
            })
            .join('');
        }
      }
    }
  }

  function renderTimelineGroupFilter() {
    const box = document.getElementById('tl-group-filter');
    if (!box) return;
    const baseGroups = ['Друзья', 'Коллеги', 'Семья'];
    const dynGroups = Array.from(
      new Set(
        profiles
          .filter((p) => !isSelfProfile(p))
          .map((p) => (p.group || '').trim())
          .filter((g) => g && g !== 'Личное')
      )
    );
    const allGroups = Array.from(new Set([...baseGroups, ...dynGroups]));
    if (tlGroupFilter !== 'all' && tlGroupFilter !== 'me' && !allGroups.includes(tlGroupFilter)) {
      tlGroupFilter = 'all';
    }
    const items = [
      { id: 'all', label: 'Все' },
      { id: 'me', label: 'Я' },
      ...allGroups.map((g) => ({ id: g, label: g }))
    ];
    box.innerHTML = items
      .map(
        (it) =>
          `<button type="button" class="pill ${tlGroupFilter === it.id ? 'active' : ''}" data-tl-group="${esc(it.id)}">${esc(it.label)}</button>`
      )
      .join('');
  }

  function matchesTlGroup(item) {
    if (tlGroupFilter === 'all') return true;
    const isMe = Boolean(item.is_self || item.friend_id === 'me' || item.id === 'me');
    if (tlGroupFilter === 'me') return isMe;
    return !isMe && (item.group || 'Друзья') === tlGroupFilter;
  }

  // --- 24h Day Timeline & 7×24 Summary Week Grid ---
  async function renderDayTimeline() {
    const board = document.getElementById('timeline-board');
    const heading = document.getElementById('timeline-day-heading');
    if (!board) return;

    renderTimelineGroupFilter();
    document.querySelectorAll('[data-tl-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.tlMode === tlMode);
    });

    if (tlMode === 'week') {
      await renderWeekGrid7x24(board, heading);
      return;
    }

    if (heading) {
      heading.textContent = `Почасовая сетка на ${parseYmd(selectedDate).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}`;
    }

    let daySchedules = [];
    try {
      const res = await window.ObsSync.apiFetch(`/api/calendar/timeline?start_date=${selectedDate}&days=1`);
      daySchedules = res.days?.[0]?.friends || [];
    } catch {
      daySchedules = profiles.map((f) => resolveFriendDayLocal(f, selectedDate));
    }

    daySchedules = daySchedules.filter(matchesTlGroup);
    if (daySchedules.length === 0) {
      board.innerHTML = '<div class="muted">Нет людей в выбранной группе.</div>';
      return;
    }

    const hours = ['00', '03', '06', '09', '12', '15', '18', '21', '24'];
    const now = new Date();
    const isToday = toYmd(now) === selectedDate;
    const nowPct = ((now.getHours() * 60 + now.getMinutes()) / 1440) * 100;

    const rowsHtml = daySchedules
      .map((f) => {
        const blocks = (f.intervals || [])
          .map((iv) => {
            const left = (iv.start_minute / 1440) * 100;
            const width = ((iv.end_minute - iv.start_minute) / 1440) * 100;
            return `<div class="tl-block ${iv.status}" style="left:${left}%;width:${width}%" title="${esc(iv.start_time)}–${esc(iv.end_time)}: ${esc(iv.label)}">${esc(iv.label)}</div>`;
          })
          .join('');
        return `
          <div class="tl-row">
            <div class="tl-friend-label" data-edit-friend="${esc(f.friend_id)}" title="${esc(f.work_label)}">
              <span style="font-weight:700;color:${esc(f.color)}">${esc(f.emoji || f.friend_name[0])}</span>
              <span style="overflow:hidden;text-overflow:ellipsis;">${esc(f.friend_name)}</span>
            </div>
            <div class="tl-track tl-clickable" data-tl-track="${esc(f.friend_id)}" title="Нажмите или протяните, чтобы запланировать событие">${blocks}</div>
          </div>
        `;
      })
      .join('');

    board.innerHTML = `
      <div class="tl-inner">
        <div class="tl-hours-row">
          <div>Кто / 24 часа</div>
          <div class="tl-hours-track">${hours.map((h) => `<span>${h}:00</span>`).join('')}</div>
        </div>
        ${rowsHtml}
        ${
          isToday
            ? `<div class="tl-now-line" style="left: calc(var(--tl-label-w) + (100% - var(--tl-label-w)) * ${nowPct / 100})"></div>`
            : ''
        }
      </div>
    `;
  }

  async function renderWeekGrid7x24(board, heading) {
    const selDt = parseYmd(selectedDate);
    const monOffset = (selDt.getDay() + 6) % 7;
    const weekStart = new Date(selDt.getFullYear(), selDt.getMonth(), selDt.getDate() - monOffset);
    const weekDates = [];
    for (let i = 0; i < 7; i++) {
      const dt = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i);
      weekDates.push({ ymd: toYmd(dt), dt });
    }
    const startYmd = weekDates[0].ymd;
    if (heading) {
      const endDt = weekDates[6].dt;
      heading.textContent = `Сводная неделя 7×24: ${weekDates[0].dt.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })} — ${endDt.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}`;
    }

    const daysMap = new Map();
    try {
      const res = await window.ObsSync.apiFetch(`/api/calendar/timeline?start_date=${startYmd}&days=7`);
      for (const d of res.days || []) {
        daysMap.set(d.date, (d.friends || []).filter(matchesTlGroup));
      }
    } catch {
      const filteredProfiles = profiles.filter(matchesTlGroup);
      for (const wd of weekDates) {
        daysMap.set(wd.ymd, filteredProfiles.map((p) => resolveFriendDayLocal(p, wd.ymd)));
      }
    }

    const sampleCount = (daysMap.get(startYmd) || []).length;
    if (sampleCount === 0) {
      board.innerHTML = '<div class="muted">Нет людей в выбранной группе.</div>';
      return;
    }

    const todayYmd = toYmd(new Date());
    const dows = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
    const headerCells = weekDates
      .map(
        (wd, i) =>
          `<div class="wk-hdr-cell ${wd.ymd === todayYmd ? 'today' : ''} ${wd.ymd === selectedDate ? 'selected' : ''}" data-wk-select-day="${wd.ymd}">${dows[i]} ${wd.dt.getDate()}</div>`
      )
      .join('');

    const rows = [];
    for (let h = 0; h < 24; h++) {
      const hStr = String(h).padStart(2, '0');
      const sMin = h * 60;
      const eMin = sMin + 60;
      const cells = weekDates
        .map((wd) => {
          const scheds = daysMap.get(wd.ymd) || [];
          const total = scheds.length;
          const busyList = [];
          const freeList = [];
          for (const f of scheds) {
            const hit = (f.intervals || []).find(
              (iv) => iv.status !== 'free' && iv.end_minute > sMin && iv.start_minute < eMin
            );
            if (hit) busyList.push(`${f.friend_name}: ${hit.label}`);
            else freeList.push(f.friend_name);
          }
          const busyCount = busyList.length;
          const cls =
            busyCount === 0 ? 'free' : busyCount === total ? 'busy' : 'partial';
          const label = busyCount === 0 ? '✓' : `${total - busyCount}/${total}`;
          const tip = [
            `${wd.ymd} ${hStr}:00–${String((h + 1) % 24).padStart(2, '0')}:00`,
            freeList.length ? `Свободны: ${freeList.join(', ')}` : 'Все заняты',
            busyList.length ? `Заняты: ${busyList.join('; ')}` : ''
          ]
            .filter(Boolean)
            .join('\n');
          return `<button type="button" class="wk-cell ${cls} ${wd.ymd === todayYmd ? 'today' : ''}" data-wk-date="${wd.ymd}" data-wk-hour="${hStr}" title="${esc(tip)}">${label}</button>`;
        })
        .join('');
      rows.push(`<div class="wk-row"><div class="wk-hour-lbl">${hStr}:00</div>${cells}</div>`);
    }

    board.innerHTML = `
      <div class="wk-grid-wrap">
        <div class="wk-grid">
          <div class="wk-hdr-row"><div class="wk-hour-lbl">Час</div>${headerCells}</div>
          ${rows.join('')}
        </div>
      </div>
    `;
    const wrap = board.querySelector('.wk-grid-wrap');
    if (wrap) wrap.scrollTop = 8 * 24;
  }

  // --- TAB 3: PEOPLE & MULTI-JOB MANAGER ---
  function renderFriendsManager() {
    const list = document.getElementById('friends-manage-list');
    if (!list) return;
    if (profiles.length === 0) {
      list.innerHTML = '<div class="muted">Список пуст. Нажмите «Добавить человека».</div>';
      return;
    }

    list.innerHTML = profiles
      .map((f) => {
        const isMe = isSelfProfile(f);
        const rulesDesc = (f.rules || []).length
          ? f.rules
              .map((r) => {
                if (r.type === 'weekly') {
                  const dNames = { 1: 'Пн', 2: 'Вт', 3: 'Ср', 4: 'Чт', 5: 'Пт', 6: 'Сб', 7: 'Вс' };
                  const days = (r.days || []).map((d) => dNames[d]).join(',');
                  const rng = r.ranges?.[0];
                  return `${esc(r.name || rng?.label || 'График')}: ${days} (${rng?.start || ''}–${rng?.end || ''})`;
                }
                return `${esc(r.name || 'Цикл')}: ${(r.pattern || []).length} дн. в цикле`;
              })
              .join('<br/>')
          : 'Только разовые события';

        return `
        <div class="friend-manage-card">
          <div class="now-card-top">
            <div class="friend-id-wrap">
              <div class="friend-avatar" style="background:${esc(f.color)}22;color:${esc(f.color)};font-weight:700;">${esc(f.emoji || f.name[0])}</div>
              <div>
                <div class="friend-name">${esc(f.name)} ${fmtTzBadge(f.tz_offset_minutes)} ${isMe ? '<span class="status-badge free">Мой профиль</span>' : ''}</div>
                <div class="friend-sub">${esc(f.group)} • ${esc(f.work_label || 'Без описания')}</div>
              </div>
            </div>
            <button class="btn small" data-edit-friend="${esc(f.id)}">Настроить</button>
          </div>
          <div class="muted" style="font-size:12px;">${rulesDesc}</div>
          <div class="muted" style="font-size:11px;">Событий/отгулов: ${(f.events || []).length}</div>
          <div class="btn-row">
            <button class="btn small" data-quick-event="${esc(f.id)}">${window.ObsIcons.svg('plus', 13)} Событие / Отгул</button>
            <button class="btn small" data-open-person-note="${esc(f.id)}" title="Открыть заметку о человеке">${window.ObsIcons.svg('fileText', 13)} Заметка</button>
            <button type="button" class="btn small" data-export-ics="${esc(f.id)}">${window.ObsIcons.svg('download', 13)} .ics</button>
          </div>
        </div>`;
      })
      .join('');
  }

  function populateFriendSelectors() {
    const calFilter = document.getElementById('cal-person-filter');
    if (calFilter) {
      const prev = calFilter.value;
      const friendsHtml = getFriendsOnly()
        .map((f) => `<option value="${esc(f.id)}">${esc(f.emoji)} ${esc(f.name)}</option>`)
        .join('');
      calFilter.innerHTML =
        '<option value="">Все: мои планы и люди</option><option value="__me__">Только мои планы</option>' +
        friendsHtml;
      calFilter.value = prev;
    }

    const checks = document.getElementById('mutual-friends-checks');
    if (checks) {
      const prevChecked = new Set(Array.from(checks.querySelectorAll('input:checked')).map((i) => i.value));
      checks.innerHTML = profiles
        .map(
          (f) => `
        <label class="check-chip">
          <input type="checkbox" value="${esc(f.id)}" ${prevChecked.size === 0 || prevChecked.has(f.id) ? 'checked' : ''} />
          <span>${esc(f.emoji)} ${esc(f.name)}</span>
        </label>`
        )
        .join('');
    }

    for (const selId of ['ev-friend-select', 'ics-friend-select']) {
      const sel = document.getElementById(selId);
      if (sel) {
        sel.innerHTML = profiles.map((f) => `<option value="${esc(f.id)}">${esc(f.emoji)} ${esc(f.name)}</option>`).join('');
      }
    }

    const mStart = document.getElementById('mutual-start-date');
    const mEnd = document.getElementById('mutual-end-date');
    if (mStart && !mStart.value) mStart.value = toYmd(new Date());
    if (mEnd && !mEnd.value) mEnd.value = addDaysYmd(toYmd(new Date()), 14);
  }

  // --- MULTI-JOB FRIEND MODAL ---
  function createJobPreset(preset) {
    const today = toYmd(new Date());
    if (preset === '5_2') {
      return {
        type: 'weekly',
        name: 'Основная работа 5/2',
        days: [1, 2, 3, 4, 5],
        ranges: [{ start: '09:00', end: '18:00', label: 'Работа 5/2', status: 'busy' }]
      };
    }
    if (preset === 'saturday') {
      return {
        type: 'weekly',
        name: 'Подработка по субботам',
        days: [6],
        ranges: [{ start: '10:00', end: '16:00', label: 'Суббота', status: 'busy' }]
      };
    }
    if (preset === 'weekly') {
      return {
        type: 'weekly',
        name: 'График по дням недели',
        days: [1, 3, 5],
        ranges: [{ start: '10:00', end: '19:00', label: 'Работа', status: 'busy' }]
      };
    }
    if (preset === '2_2_day' || preset === '2_2_night') {
      const isNight = preset === '2_2_night';
      const s = isNight ? '20:00' : '08:00';
      const e = isNight ? '08:00' : '20:00';
      const lbl = isNight ? 'Ночная смена 2/2' : 'Дневная смена 2/2';
      return {
        type: 'cycle',
        name: lbl,
        anchor_date: today,
        pattern: [
          { label: lbl, ranges: [{ start: s, end: e, label: lbl, status: 'busy' }] },
          { label: lbl, ranges: [{ start: s, end: e, label: lbl, status: 'busy' }] },
          { label: 'Выходной', ranges: [] },
          { label: 'Выходной', ranges: [] }
        ]
      };
    }
    if (preset === '1_3') {
      return {
        type: 'cycle',
        name: 'Сутки через трое (1/3)',
        anchor_date: today,
        pattern: [
          { label: 'Сутки', ranges: [{ start: '08:00', end: '08:00', label: 'Суточная смена', status: 'busy' }] },
          { label: 'Отсыпной', ranges: [{ start: '08:00', end: '15:00', label: 'Отдых после суток', status: 'sleep' }] },
          { label: 'Выходной', ranges: [] },
          { label: 'Выходной', ranges: [] }
        ]
      };
    }
    return {
      type: 'cycle',
      name: 'Цикличный график',
      anchor_date: today,
      pattern: [
        { label: 'Смена', ranges: [{ start: '09:00', end: '21:00', label: 'Смена', status: 'busy' }] },
        { label: 'Выходной', ranges: [] }
      ]
    };
  }

  function renderRulesEditor() {
    const list = document.getElementById('fr-rules-list');
    if (!list) return;
    if (editingRules.length === 0) {
      list.innerHTML = '<div class="muted">Нет регулярных работ — используются только разовые события или .ics. Нажмите кнопку выше, чтобы добавить работу.</div>';
      return;
    }

    const dNames = [
      [1, 'Пн'],
      [2, 'Вт'],
      [3, 'Ср'],
      [4, 'Чт'],
      [5, 'Пт'],
      [6, 'Сб'],
      [7, 'Вс']
    ];

    list.innerHTML = editingRules
      .map((rule, rIdx) => {
        const jobName = rule.name || rule.ranges?.[0]?.label || (rule.type === 'cycle' ? 'Цикл смен' : 'Работа');
        if (rule.type === 'weekly') {
          const rngs = rule.ranges || [{ start: '09:00', end: '18:00', label: jobName, status: 'busy' }];
          const workStart = rngs[0]?.start || '09:00';
          const workEnd = rngs[rngs.length - 1]?.end || '18:00';
          const breakStart = rngs.length >= 2 ? rngs[0].end : '';
          const breakEnd = rngs.length >= 2 ? rngs[1].start : '';
          return `
            <div class="job-rule-card" data-rule-idx="${rIdx}">
              <div class="job-rule-hdr">
                <input type="text" class="job-name-input" data-rule-name="${rIdx}" value="${esc(jobName)}" placeholder="Название работы (напр. Подработка Сб)" />
                <button type="button" class="btn small danger" data-del-rule="${rIdx}">Удалить</button>
              </div>
              <div class="days-pills">
                ${dNames
                  .map(
                    ([dNum, dLbl]) =>
                      `<label><input type="checkbox" data-rule-day="${rIdx}:${dNum}" ${(rule.days || []).includes(dNum) ? 'checked' : ''} /> ${dLbl}</label>`
                  )
                  .join('')}
              </div>
              <div class="form-row">
                <div class="form-group" style="margin:0;">
                  <label>Начало</label>
                  <input type="time" data-rule-wk-start="${rIdx}" value="${esc(workStart)}" />
                </div>
                <div class="form-group" style="margin:0;">
                  <label>Конец</label>
                  <input type="time" data-rule-wk-end="${rIdx}" value="${esc(workEnd)}" />
                </div>
                <div class="form-group" style="margin:0;">
                  <label>Обед с (опц.)</label>
                  <input type="time" data-rule-brk-start="${rIdx}" value="${esc(breakStart)}" />
                </div>
                <div class="form-group" style="margin:0;">
                  <label>Обед до (опц.)</label>
                  <input type="time" data-rule-brk-end="${rIdx}" value="${esc(breakEnd)}" />
                </div>
              </div>
            </div>
          `;
        }

        const cycDays = (rule.pattern || [])
          .map((day, dIdx) => {
            const rng = day.ranges?.[0];
            const isOff = !rng;
            return `
              <div class="cyc-day-row">
                <strong>День ${dIdx + 1}</strong>
                <input type="text" data-cyc-day-lbl="${rIdx}:${dIdx}" value="${esc(day.label || (isOff ? 'Выходной' : 'Смена'))}" style="width:120px" />
                ${
                  isOff
                    ? '<span class="status-badge free">Выходной</span>'
                    : `<input type="time" data-cyc-day-start="${rIdx}:${dIdx}" value="${esc(rng.start)}" /> — <input type="time" data-cyc-day-end="${rIdx}:${dIdx}" value="${esc(rng.end)}" />`
                }
                <button type="button" class="btn small danger" data-del-cyc-day="${rIdx}:${dIdx}">✕</button>
              </div>
            `;
          })
          .join('');

        return `
          <div class="job-rule-card" data-rule-idx="${rIdx}">
            <div class="job-rule-hdr">
              <input type="text" class="job-name-input" data-rule-name="${rIdx}" value="${esc(jobName)}" placeholder="Название графика (напр. Смены 2/2)" />
              <button type="button" class="btn small danger" data-del-rule="${rIdx}">Удалить</button>
            </div>
            <div class="form-row" style="margin-bottom:8px;">
              <div class="form-group" style="margin:0;">
                <label>Дата старта цикла (День 1)</label>
                <input type="date" data-rule-anchor="${rIdx}" value="${esc(rule.anchor_date || toYmd(new Date()))}" />
              </div>
              <div class="form-group" style="margin:0;">
                <label>Дни цикла</label>
                <div class="btn-row" style="margin-top:0;">
                  <button type="button" class="btn small" data-add-cyc-work="${rIdx}">+ Смена</button>
                  <button type="button" class="btn small" data-add-cyc-off="${rIdx}">+ Выходной</button>
                </div>
              </div>
            </div>
            <div>${cycDays}</div>
          </div>
        `;
      })
      .join('');
  }

  function renderFriendEventsEditor() {
    const box = document.getElementById('fr-events-list');
    if (!box) return;
    if (editingEvents.length === 0) {
      box.innerHTML = '<div class="muted">Нет разовых событий или отгулов.</div>';
      return;
    }
    box.innerHTML = editingEvents
      .map((ev, idx) => {
        const recLbl = recurrenceLabelRu(ev.recurrence);
        return `
      <div class="fr-event-row">
        <div>
          <span class="status-badge ${ev.status}">${statusLabelRu(ev.status)}</span>
          <strong>${esc(ev.title)}</strong>
          <span class="muted">${esc(ev.start.replace('T', ' '))} → ${esc(ev.end.replace('T', ' '))}${recLbl ? ` • ${esc(recLbl)}` : ''}</span>
        </div>
        <button type="button" class="btn small danger" data-del-ev-idx="${idx}">✕</button>
      </div>`;
      })
      .join('');
  }

  function openFriendModal(friendId = null) {
    const modal = document.getElementById('modal-friend');
    const f = friendId
      ? profiles.find((x) => x.id === friendId)
      : {
          id: '',
          name: '',
          is_self: false,
          emoji: 'Д',
          color: '#3b82f6',
          group: 'Друзья',
          work_label: '',
          contact: '',
          rules: [createJobPreset('5_2')],
          events: []
        };
    if (!f) return;

    const isMe = isSelfProfile(f);
    document.getElementById('friend-modal-title').textContent = friendId
      ? `Настройка: ${f.name}`
      : 'Новый человек (друзья / коллеги)';
    document.getElementById('fr-id').value = f.id || '';
    document.getElementById('fr-is-self').value = String(isMe);
    document.getElementById('fr-name').value = f.name || '';
    document.getElementById('fr-emoji').value = f.emoji || 'Д';
    document.getElementById('fr-color').value = f.color || '#3b82f6';
    document.getElementById('fr-group').value = f.group || 'Друзья';
    document.getElementById('fr-work-label').value = f.work_label || '';
    document.getElementById('fr-contact').value = f.contact || '';
    const tzSel = document.getElementById('fr-tz');
    if (tzSel) {
      const tzVal = f.tz_offset_minutes !== null && f.tz_offset_minutes !== undefined ? String(f.tz_offset_minutes) : '';
      if (tzVal && !Array.from(tzSel.options).some((o) => o.value === tzVal)) {
        const opt = document.createElement('option');
        opt.value = tzVal;
        opt.textContent = `UTC${Number(tzVal) >= 0 ? '+' : ''}${(Number(tzVal) / 60).toFixed(1).replace(/\.0$/, '')}`;
        tzSel.appendChild(opt);
      }
      tzSel.value = tzVal;
    }
    const noteBtn = document.getElementById('btn-fr-open-note');
    if (noteBtn) noteBtn.style.display = friendId && !isMe ? 'inline-flex' : 'none';
    document.getElementById('btn-fr-delete').style.display = friendId && !isMe ? 'inline-flex' : 'none';

    editingRules = JSON.parse(JSON.stringify(f.rules || []));
    editingEvents = JSON.parse(JSON.stringify(f.events || []));
    renderRulesEditor();
    renderFriendEventsEditor();
    modal.classList.remove('hidden');
  }

  async function saveFriendFromModal() {
    const id = document.getElementById('fr-id').value.trim();
    const isSelf = document.getElementById('fr-is-self').value === 'true' || id === 'me';
    const name = document.getElementById('fr-name').value.trim();
    if (!name) {
      window.ObsApp?.showToast('Введите имя');
      return;
    }

    // Ensure range labels reflect job names cleanly
    const finalRules = editingRules.map((r) => {
      if (r.type === 'weekly') {
        const lbl = r.name || r.ranges?.[0]?.label || 'Работа';
        return {
          ...r,
          ranges: (r.ranges || [{ start: '09:00', end: '18:00', status: 'busy' }]).map((rng) => ({
            ...rng,
            label: lbl
          }))
        };
      }
      return r;
    });

    let workLabel = document.getElementById('fr-work-label').value.trim();
    if (!workLabel && finalRules.length > 0) {
      workLabel = finalRules.map((r) => r.name || 'Работа').join(' + ');
    }

    const tzRaw = document.getElementById('fr-tz')?.value ?? '';
    const tz_offset_minutes = tzRaw === '' ? null : Number(tzRaw);
    const existing = id ? profiles.find((x) => x.id === id) : null;
    const payload = {
      id: id || `friend-${Date.now()}`,
      name,
      is_self: isSelf,
      emoji: document.getElementById('fr-emoji').value.trim() || name[0] || 'Д',
      color: document.getElementById('fr-color').value || '#3b82f6',
      group: document.getElementById('fr-group').value.trim() || (isSelf ? 'Личное' : 'Друзья'),
      work_label: workLabel,
      contact: document.getElementById('fr-contact').value.trim() || null,
      tz_offset_minutes,
      note_path: existing?.note_path || null,
      rules: finalRules,
      events: editingEvents,
      ics_urls: existing?.ics_urls || [],
      updated_at: Date.now()
    };

    try {
      await window.ObsSync.apiFetch('/api/friends', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      await refreshData();
      window.ObsApp?.showToast('Профиль и графики сохранены');
    } catch (err) {
      if (err.isOffline) {
        await window.ObsDB.putFriend(payload);
        await window.ObsDB.queueFriendOp({ id: payload.id, friend: payload, deleted: false });
        await window.ObsSync.refreshPendingBadge();
        profiles = await window.ObsDB.getAllFriends();
        nowStatuses = computeNowLocal();
        renderAllViews();
        window.ObsGDrive?.scheduleAutoSync?.();
        window.ObsApp?.showToast('Сохранено локально');
      } else {
        window.ObsApp?.showToast(`Ошибка: ${err.message}`);
      }
    }
    document.getElementById('modal-friend').classList.add('hidden');
  }

  // --- EVENT / PERSONAL PLANNER MODAL ---
  function openEventModal(friendId = null, targetDate = null, startTime = '18:00', endTime = '20:00') {
    populateFriendSelectors();
    const targetId = friendId || getSelfProfile().id;
    const sel = document.getElementById('ev-friend-select');
    if (sel) sel.value = targetId;

    const ymd = targetDate || selectedDate || toYmd(new Date());
    const isSelf = targetId === 'me' || isSelfProfile(profiles.find((p) => p.id === targetId));
    document.getElementById('modal-event-title').textContent = isSelf
      ? 'Запланировать событие для себя'
      : 'Добавить событие или отгул другу';

    document.getElementById('ev-title').value = '';
    document.getElementById('ev-notes').value = '';
    document.getElementById('ev-status').value = 'busy';
    document.getElementById('ev-all-day').checked = false;
    document.getElementById('ev-create-note').checked = false;
    document.getElementById('ev-start').value = `${ymd}T${startTime}`;
    document.getElementById('ev-end').value = `${ymd}T${endTime}`;
    document.getElementById('ev-start-date').value = ymd;
    document.getElementById('ev-end-date').value = ymd;
    const recSel = document.getElementById('ev-recurrence');
    const recUntil = document.getElementById('ev-recurrence-until');
    const recWrap = document.getElementById('ev-recurrence-until-wrap');
    if (recSel) recSel.value = '';
    if (recUntil) recUntil.value = '';
    if (recWrap) recWrap.classList.add('hidden');
    toggleEventAllDay();
    updateEventConflictHint();
    document.getElementById('modal-event').classList.remove('hidden');
    document.getElementById('ev-title').focus();
  }

  function updateEventConflictHint() {
    const box = document.getElementById('ev-conflict-hint');
    if (!box) return;
    const friendId = document.getElementById('ev-friend-select')?.value;
    let friend = profiles.find((f) => f.id === friendId);
    if (!friend && friendId === 'me') friend = getSelfProfile();
    if (!friend) {
      box.classList.add('hidden');
      return;
    }

    const allDay = document.getElementById('ev-all-day')?.checked;
    const status = document.getElementById('ev-status')?.value || 'busy';
    const startVal = allDay
      ? document.getElementById('ev-start-date')?.value
      : document.getElementById('ev-start')?.value;
    const endVal = allDay
      ? document.getElementById('ev-end-date')?.value
      : document.getElementById('ev-end')?.value;
    const ymd = (startVal || '').slice(0, 10);
    if (!ymd) {
      box.classList.add('hidden');
      return;
    }

    let sMin = 0;
    let eMin = 1440;
    if (!allDay && startVal?.includes('T') && endVal?.includes('T')) {
      const parsedS = parseHhmm(startVal.slice(11, 16));
      const parsedE = endVal.slice(0, 10) === ymd ? parseHhmm(endVal.slice(11, 16)) : 1440;
      if (parsedS !== null && parsedE !== null && parsedE > parsedS) {
        sMin = parsedS;
        eMin = parsedE;
      }
    }

    const sched = resolveFriendDayLocal(friend, ymd);
    const overlaps = (sched.intervals || []).filter(
      (iv) => iv.status !== 'free' && iv.end_minute > sMin && iv.start_minute < eMin
    );

    box.classList.remove('hidden', 'warn', 'ok');
    if (status === 'free') {
      box.classList.add('ok');
      box.textContent =
        overlaps.length > 0
          ? `Отгул снимет пересекающиеся смены: ${overlaps.map((o) => `${o.start_time}–${o.end_time} (${o.label})`).join(', ')}`
          : 'Этот день/интервал и так свободен.';
    } else if (overlaps.length > 0) {
      box.classList.add('warn');
      box.textContent = `Пересечение с занятостью: ${overlaps.map((o) => `${o.start_time}–${o.end_time} ${o.label}`).join('; ')}`;
    } else {
      box.classList.add('ok');
      box.textContent = `Окно ${fmtHhmm(sMin)}–${fmtHhmm(eMin)} полностью свободно.`;
    }
  }

  function toggleEventAllDay() {
    const allDay = document.getElementById('ev-all-day').checked;
    document.getElementById('ev-start').classList.toggle('hidden', allDay);
    document.getElementById('ev-end').classList.toggle('hidden', allDay);
    document.getElementById('ev-start-date').classList.toggle('hidden', !allDay);
    document.getElementById('ev-end-date').classList.toggle('hidden', !allDay);
    updateEventConflictHint();
  }

  async function saveQuickEvent() {
    const friendId = document.getElementById('ev-friend-select').value;
    let friend = profiles.find((f) => f.id === friendId);
    if (!friend && friendId === 'me') friend = getSelfProfile();
    if (!friend) return;

    const allDay = document.getElementById('ev-all-day').checked;
    const status = document.getElementById('ev-status').value;
    const title =
      document.getElementById('ev-title').value.trim() ||
      (status === 'free' ? 'Отгул / Выходной' : 'Запланированное событие');
    const notes = document.getElementById('ev-notes').value.trim() || null;
    const startVal = allDay ? document.getElementById('ev-start-date').value : document.getElementById('ev-start').value;
    const endVal = allDay ? document.getElementById('ev-end-date').value : document.getElementById('ev-end').value;
    const recFreq = document.getElementById('ev-recurrence')?.value || '';
    const recUntil = document.getElementById('ev-recurrence-until')?.value || '';

    const ev = {
      id: `ev-${Date.now()}`,
      title,
      start: startVal,
      end: endVal,
      all_day: allDay,
      status,
      source: 'manual',
      notes,
      recurrence: recFreq ? { freq: recFreq, interval: 1, until: recUntil || null } : null
    };

    try {
      await window.ObsSync.apiFetch(`/api/friends/${encodeURIComponent(friend.id)}/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ev)
      });
      await refreshData();
      window.ObsApp?.showToast('Событие добавлено');
    } catch (err) {
      if (err.isOffline) {
        const updated = { ...friend, events: [...(friend.events || []), ev], updated_at: Date.now() };
        await window.ObsDB.putFriend(updated);
        await window.ObsDB.queueFriendOp({ id: updated.id, friend: updated, deleted: false });
        await window.ObsSync.refreshPendingBadge();
        profiles = await window.ObsDB.getAllFriends();
        nowStatuses = computeNowLocal();
        renderAllViews();
        window.ObsGDrive?.scheduleAutoSync?.();
        window.ObsApp?.showToast('Событие сохранено локально');
      } else {
        window.ObsApp?.showToast(`Ошибка: ${err.message}`);
      }
    }

    if (document.getElementById('ev-create-note')?.checked) {
      const datePart = startVal.slice(0, 10);
      const safeTitle = title.replace(/[\\/:*?"<>|]/g, '-');
      const notePath = `События/${datePart} ${safeTitle}.md`;
      const body = `---\ntags: [event]\ndate: ${datePart}\n---\n\n# ${title}\n\n- **Дата**: ${startVal.replace('T', ' ')} — ${endVal.replace('T', ' ')}\n${notes ? `- **Детали**: ${notes}\n` : ''}\n## Заметки\n- [ ] \n`;
      await window.ObsApp?.createAndOpenNote(notePath, body);
    }

    document.getElementById('modal-event').classList.add('hidden');
  }

  async function deleteFriendEventById(friendId, eventId) {
    try {
      await window.ObsSync.apiFetch(`/api/friends/${encodeURIComponent(friendId)}/events/${encodeURIComponent(eventId)}`, {
        method: 'DELETE'
      });
      await refreshData();
      window.ObsApp?.showToast('Событие удалено');
    } catch (err) {
      if (err.isOffline) {
        const f = profiles.find((x) => x.id === friendId);
        if (f) {
          const updated = { ...f, events: (f.events || []).filter((e) => e.id !== eventId), updated_at: Date.now() };
          await window.ObsDB.putFriend(updated);
          await window.ObsDB.queueFriendOp({ id: updated.id, friend: updated, deleted: false });
          await window.ObsSync.refreshPendingBadge();
          profiles = await window.ObsDB.getAllFriends();
          nowStatuses = computeNowLocal();
          renderAllViews();
          window.ObsGDrive?.scheduleAutoSync?.();
        }
      }
    }
  }

  let lastMutualSlots = [];
  let lastMutualNames = '';

  function scoreMutualSlot(s) {
    const dt = parseYmd(s.date);
    const dow = dt.getDay(); // 0=Sun, 6=Sat
    const isWeekend = dow === 0 || dow === 6;
    const startH = Number((s.start_time || '00:00').split(':')[0]);
    const endH = Number((s.end_time || '00:00').split(':')[0]);
    const hasEvening = endH >= 19 || startH >= 17;
    return (isWeekend ? 40 : 0) + (hasEvening ? 30 : 0) + Math.min(240, s.duration_minutes || 0) / 4;
  }

  async function copyMutualSlotsForChat() {
    if (!lastMutualSlots.length) {
      window.ObsApp?.showToast('Сначала найдите свободные окна');
      return;
    }
    const header = lastMutualNames ? `Когда свободны (${lastMutualNames}):` : 'Общие свободные окна:';
    const top = lastMutualSlots.slice(0, 5).map((s, idx) => {
      const dow = parseYmd(s.date).toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'short' });
      const hrs = (s.duration_minutes / 60).toFixed(1).replace(/\.0$/, '');
      return `${idx + 1}. ${dow} — ${s.start_time}–${s.end_time} (${hrs} ч)`;
    });
    const text = [header, ...top].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      window.ObsApp?.showToast('Слоты скопированы для чата');
    } catch {
      window.ObsApp?.showToast('Не удалось скопировать в буфер');
    }
  }

  function applyMutualPreset(preset) {
    const today = toYmd(new Date());
    const startEl = document.getElementById('mutual-start-date');
    const endEl = document.getElementById('mutual-end-date');
    const wsEl = document.getElementById('mutual-win-start');
    const weEl = document.getElementById('mutual-win-end');
    const durEl = document.getElementById('mutual-min-dur');
    if (preset === '7d' && startEl && endEl) {
      startEl.value = today;
      endEl.value = addDaysYmd(today, 6);
    } else if (preset === '14d' && startEl && endEl) {
      startEl.value = today;
      endEl.value = addDaysYmd(today, 13);
    } else if (preset === 'evening' && wsEl && weEl) {
      wsEl.value = '18:00';
      weEl.value = '23:30';
    } else if (preset === 'day' && wsEl && weEl) {
      wsEl.value = '10:00';
      weEl.value = '18:00';
    } else if (preset === '120m' && durEl) {
      durEl.value = '120';
    } else if (preset === '180m' && durEl) {
      durEl.value = '180';
    }
    findMutualSlots();
  }

  function getTodayOverview() {
    const ymd = toYmd(new Date());
    const label = parseYmd(ymd).toLocaleDateString('ru-RU', {
      weekday: 'long',
      day: 'numeric',
      month: 'long'
    });
    const me = getSelfProfile();
    const myBlocks = me ? (resolveFriendDayLocal(me, ymd).intervals || []).filter((iv) => iv.status !== 'free') : [];
    const friendsList = getFriendsOnly();
    const friendsFree = [];
    const friendsBusy = [];
    for (const f of friendsList) {
      const sched = resolveFriendDayLocal(f, ymd);
      const busy = (sched.intervals || []).filter((iv) => iv.status !== 'free');
      if (busy.length === 0) {
        friendsFree.push({ id: f.id, name: f.name, note: 'Свободен весь день' });
      } else {
        const eveningFree = computeFreeSlotsForDay([f], ymd, '18:00', '23:30', 60);
        if (eveningFree.length > 0) {
          friendsFree.push({ id: f.id, name: f.name, note: `Своб. ${eveningFree[0].start_time}–${eveningFree[0].end_time}` });
        } else {
          const iv = busy[0];
          friendsBusy.push({ id: f.id, name: f.name, note: `${iv.start_time}–${iv.end_time} ${iv.label || ''}`.trim() });
        }
      }
    }
    const mutualSlots = friendsList.length > 0 ? computeFreeSlotsForDay(profiles, ymd, '09:00', '23:30', 60) : [];
    return { date: ymd, label, myBlocks, friendsFree, friendsBusy, mutualSlots };
  }

  async function findMutualSlots() {
    const selectedIds = Array.from(document.querySelectorAll('#mutual-friends-checks input:checked')).map((i) => i.value);
    const startDate = document.getElementById('mutual-start-date').value;
    const endDate = document.getElementById('mutual-end-date').value;
    const winStart = document.getElementById('mutual-win-start').value || '10:00';
    const winEnd = document.getElementById('mutual-win-end').value || '23:00';
    const minDur = Number(document.getElementById('mutual-min-dur').value || 60);

    let slots = [];
    try {
      slots = await window.ObsSync.apiFetch('/api/calendar/mutual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          friend_ids: selectedIds,
          start_date: startDate,
          end_date: endDate,
          min_duration_minutes: minDur,
          window_start: winStart,
          window_end: winEnd
        })
      });
    } catch {
      const selFriends = profiles.filter((f) => selectedIds.length === 0 || selectedIds.includes(f.id));
      let cur = startDate;
      for (let i = 0; i < 60 && cur <= endDate; i++) {
        slots.push(...computeFreeSlotsForDay(selFriends, cur, winStart, winEnd, minDur));
        cur = addDaysYmd(cur, 1);
      }
    }

    const list = document.getElementById('mutual-slots-list');
    const copyBtn = document.getElementById('btn-copy-mutual-slots');
    if (!list) return;
    if (slots.length === 0) {
      lastMutualSlots = [];
      lastMutualNames = '';
      if (copyBtn) copyBtn.classList.add('hidden');
      list.innerHTML = '<div class="muted">Общих свободных окон с заданными параметрами не найдено.</div>';
      return;
    }

    const names = profiles
      .filter((f) => selectedIds.includes(f.id) && !isSelfProfile(f))
      .map((f) => f.name)
      .join(', ');

    const ranked = slots
      .slice()
      .map((s) => ({ ...s, _score: scoreMutualSlot(s) }))
      .sort((a, b) => b._score - a._score || a.date.localeCompare(b.date));
    const topKeys = new Set(ranked.slice(0, 3).map((s) => `${s.date}|${s.start_time}|${s.end_time}`));
    const rankMap = new Map();
    ranked.slice(0, 3).forEach((s, idx) => rankMap.set(`${s.date}|${s.start_time}|${s.end_time}`, idx + 1));

    lastMutualSlots = ranked;
    lastMutualNames = names;
    if (copyBtn) copyBtn.classList.remove('hidden');

    const ordered = [
      ...ranked.slice(0, 3),
      ...slots.filter((s) => !topKeys.has(`${s.date}|${s.start_time}|${s.end_time}`))
    ];

    list.innerHTML = ordered
      .map((s) => {
        const key = `${s.date}|${s.start_time}|${s.end_time}`;
        const rank = rankMap.get(key);
        const dow = parseYmd(s.date).toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'short' });
        const hrs = (s.duration_minutes / 60).toFixed(1).replace(/\.0$/, '');
        const badge = rank ? `<span class="status-badge free">${rank === 1 ? 'Лучший' : `Топ-${rank}`}</span>` : '';
        return `
          <div class="mutual-slot-item ${rank ? 'top-slot' : ''}">
            <div>
              <strong>${dow} (${s.date})</strong> ${badge}
              <div>${s.start_time} – ${s.end_time} <span class="muted">${hrs} ч свободно</span></div>
            </div>
            <div class="btn-row" style="margin:0;">
              <button class="btn small" data-book-slot="${s.date}" data-book-start="${s.start_time}" data-book-end="${s.end_time}">+ В планы</button>
              <button class="btn small" data-meeting-date="${s.date}" data-meeting-time="${s.start_time}–${s.end_time}" data-meeting-names="${esc(names)}">${window.ObsIcons.svg('fileText', 13)} Заметка</button>
            </div>
          </div>`;
      })
      .join('');
  }

  async function toggleDailyNoteTask(path, lineIdx, checked) {
    try {
      const doc = await window.ObsApp?.fetchNoteDoc(path);
      if (!doc) return;
      const lines = doc.content.replace(/\r\n/g, '\n').split('\n');
      if (lines[lineIdx] === undefined) return;
      lines[lineIdx] = checked ? lines[lineIdx].replace(/\[ \]/, '[x]') : lines[lineIdx].replace(/\[[xX]\]/, '[ ]');
      const newContent = lines.join('\n');
      await window.ObsSync.apiFetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, content: newContent, base_hash: doc.meta.hash })
      }).then(async (saved) => {
        await window.ObsDB.putNote(saved);
      }).catch(async () => {
        await window.ObsDB.putNote({ ...doc, content: newContent });
        await window.ObsDB.queueNoteChange({
          path,
          content: newContent,
          deleted: false,
          base_hash: doc.meta.hash,
          client_updated_at: Date.now()
        });
        await window.ObsSync.refreshPendingBadge();
        window.ObsGDrive?.scheduleAutoSync?.();
      });
      await renderSelectedAgenda();
    } catch {}
  }

  async function openPersonNote(friendId) {
    const f = profiles.find((x) => x.id === friendId);
    if (!f || !window.ObsApp) return;
    const safeName = (f.name || 'Человек').replace(/[\\/:*?"<>|]/g, '-').trim();
    const notePath = f.note_path || `People/${safeName}.md`;

    if (f.note_path !== notePath) {
      const updated = { ...f, note_path: notePath, updated_at: Date.now() };
      try {
        await window.ObsSync.apiFetch('/api/friends', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(updated)
        });
        f.note_path = notePath;
      } catch (err) {
        if (err.isOffline) {
          await window.ObsDB.putFriend(updated);
          await window.ObsDB.queueFriendOp({ id: updated.id, friend: updated, deleted: false });
          await window.ObsSync.refreshPendingBadge();
          window.ObsGDrive?.scheduleAutoSync?.();
          f.note_path = notePath;
        }
      }
    }

    const existing = await window.ObsApp.fetchNoteDoc(notePath);
    if (existing) {
      await window.ObsApp.openNote(notePath);
    } else {
      const evLines = (f.events || [])
        .slice()
        .sort((a, b) => (a.start || '').localeCompare(b.start || ''))
        .slice(0, 12)
        .map((ev) => `- ${ev.start.replace('T', ' ')} → ${ev.end.replace('T', ' ')} — **${ev.title}** (${statusLabelRu(ev.status)})`);
      const tmpl = [
        '---',
        'tags: [people]',
        `group: ${f.group || 'Друзья'}`,
        ...(f.contact ? [`contact: "${f.contact}"`] : []),
        ...(f.work_label ? [`work: "${f.work_label}"`] : []),
        '---',
        '',
        `# ${f.name}`,
        '',
        `- **Группа**: ${f.group || 'Друзья'}`,
        `- **Работа / график**: ${f.work_label || 'Не указан'}`,
        ...(f.contact ? [`- **Контакт**: ${f.contact}`] : []),
        ...(evLines.length > 0 ? ['', '## События и отгулы из календаря', ...evLines] : []),
        '',
        '## Идеи встреч и заметки',
        '- [ ] ',
        ''
      ].join('\n');
      await window.ObsApp.createAndOpenNote(notePath, tmpl);
    }
    document.getElementById('modal-friend')?.classList.add('hidden');
    window.ObsApp.switchView('notes');
  }

  function buildDaySummaryText(targetYmd = selectedDate) {
    const dtLabel = parseYmd(targetYmd).toLocaleDateString('ru-RU', {
      weekday: 'long',
      day: 'numeric',
      month: 'long'
    });
    const lines = [`План на ${dtLabel} (${targetYmd}):`];
    const me = getSelfProfile();
    const mySched = resolveFriendDayLocal(me, targetYmd);
    const myBlocks = (mySched.intervals || []).filter((iv) => iv.status !== 'free');
    if (myBlocks.length > 0) {
      lines.push('');
      lines.push('Мои дела:');
      for (const iv of myBlocks) {
        lines.push(`- ${iv.start_time}–${iv.end_time}: ${iv.label}`);
      }
    }

    const friendsList = getFriendsOnly();
    if (friendsList.length > 0) {
      lines.push('');
      lines.push('Друзья:');
      for (const f of friendsList) {
        const s = resolveFriendDayLocal(f, targetYmd);
        const busy = (s.intervals || []).filter((iv) => iv.status !== 'free');
        if (busy.length === 0) {
          lines.push(`- ${f.name}: свободен весь день`);
        } else {
          const desc = busy.map((iv) => `${iv.start_time}–${iv.end_time} (${iv.label})`).join(', ');
          lines.push(`- ${f.name}: ${desc}`);
        }
      }
      const slots = computeFreeSlotsForDay(profiles, targetYmd, '09:00', '23:30', 60);
      if (slots.length > 0) {
        lines.push('');
        lines.push('Общие свободные окна:');
        for (const sl of slots) {
          lines.push(`- ${sl.start_time}–${sl.end_time}`);
        }
      }
    }
    return lines.join('\n');
  }

  async function copyDaySummaryText() {
    try {
      await navigator.clipboard.writeText(buildDaySummaryText(selectedDate));
      window.ObsApp?.showToast('Сводка дня скопирована в буфер');
    } catch {
      window.ObsApp?.showToast('Не удалось скопировать в буфер');
    }
  }

  // --- Client-side ICS parser & exporter (for Serverless / Google Drive mode) ---
  function unfoldIcsLines(raw) {
    const out = [];
    for (const line of String(raw || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')) {
      if ((line.startsWith(' ') || line.startsWith('\t')) && out.length > 0) {
        out[out.length - 1] += line.slice(1);
      } else {
        out.push(line);
      }
    }
    return out;
  }

  function parseIcsDtLocal(val) {
    const v = (val || '').trim();
    if (/^\d{8}$/.test(v)) {
      return { allDay: true, ymd: `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` };
    }
    const m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z?)$/);
    if (!m) return null;
    const [, yr, mo, dy, hr, mi, sc = '00', z] = m;
    if (z === 'Z') {
      const dt = new Date(Date.UTC(+yr, +mo - 1, +dy, +hr, +mi, +sc));
      return {
        allDay: false,
        dtStr: `${toYmd(dt)}T${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`,
        ms: dt.getTime()
      };
    }
    const dt = new Date(+yr, +mo - 1, +dy, +hr, +mi, +sc);
    return { allDay: false, dtStr: `${yr}-${mo}-${dy}T${hr}:${mi}`, ms: dt.getTime() };
  }

  function parseIcsEventsLocal(icsText, horizonDays = 120, source = 'ics') {
    const lines = unfoldIcsLines(icsText);
    const events = [];
    let cur = null;
    const unesc = (s) => String(s || '').replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
    const winStart = addDaysYmd(toYmd(new Date()), -30);
    const winEnd = addDaysYmd(toYmd(new Date()), horizonDays);

    for (const line of lines) {
      const t = line.trim();
      if (t.toUpperCase() === 'BEGIN:VEVENT') { cur = {}; continue; }
      if (t.toUpperCase() === 'END:VEVENT' && cur) {
        if (cur.status !== 'CANCELLED' && cur.transp !== 'TRANSPARENT' && cur.dtstart) {
          const s = parseIcsDtLocal(cur.dtstart);
          const e = cur.dtend ? parseIcsDtLocal(cur.dtend) : null;
          if (s) {
            const st = cur.status === 'TENTATIVE' ? 'tentative' : 'busy';
            const title = cur.summary || 'Событие (ICS)';
            const rrule = (cur.rrule || '').toUpperCase();
            let rec = null;
            if (rrule) {
              const parts = Object.fromEntries(rrule.split(';').map((p) => p.split('=')));
              const freqMap = { DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' };
              if (freqMap[parts.FREQ]) {
                const untilRaw = parts.UNTIL ? parts.UNTIL.split('T')[0] : '';
                const until = /^\d{8}$/.test(untilRaw) ? `${untilRaw.slice(0, 4)}-${untilRaw.slice(4, 6)}-${untilRaw.slice(6, 8)}` : null;
                rec = { freq: freqMap[parts.FREQ], interval: Math.max(1, Number(parts.INTERVAL || 1)), until };
              }
            }
            if (s.allDay) {
              const endYmd = e?.allDay && e.ymd > s.ymd ? addDaysYmd(e.ymd, -1) : s.ymd;
              if (rec || (endYmd >= winStart && s.ymd <= winEnd)) {
                events.push({
                  id: `ics-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                  title,
                  start: s.ymd,
                  end: endYmd,
                  all_day: true,
                  status: st,
                  source,
                  ics_uid: cur.uid || null,
                  notes: cur.description || null,
                  recurrence: rec
                });
              }
            } else {
              const endDt = e && !e.allDay && e.ms > s.ms ? e : { ms: s.ms + 3600000 };
              const eDate = new Date(endDt.ms);
              const eStr = `${toYmd(eDate)}T${String(eDate.getHours()).padStart(2, '0')}:${String(eDate.getMinutes()).padStart(2, '0')}`;
              if (rec || (eStr.slice(0, 10) >= winStart && s.dtStr.slice(0, 10) <= winEnd)) {
                events.push({
                  id: `ics-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                  title,
                  start: s.dtStr,
                  end: eStr,
                  all_day: false,
                  status: st,
                  source,
                  ics_uid: cur.uid || null,
                  notes: cur.description || null,
                  recurrence: rec
                });
              }
            }
          }
        }
        cur = null;
        continue;
      }
      if (!cur) continue;
      const col = line.indexOf(':');
      if (col <= 0) continue;
      const name = line.slice(0, col).split(';')[0].trim().toUpperCase();
      const val = line.slice(col + 1);
      if (name === 'UID') cur.uid = val.trim();
      else if (name === 'SUMMARY') cur.summary = unesc(val.trim());
      else if (name === 'DESCRIPTION') cur.description = unesc(val.trim());
      else if (name === 'DTSTART') cur.dtstart = val.trim();
      else if (name === 'DTEND') cur.dtend = val.trim();
      else if (name === 'RRULE') cur.rrule = val.trim();
      else if (name === 'STATUS') cur.status = val.trim().toUpperCase();
      else if (name === 'TRANSP') cur.transp = val.trim().toUpperCase();
    }
    return events;
  }

  function exportFriendIcsLocal(friend) {
    const startYmd = addDaysYmd(toYmd(new Date()), -7);
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Tempo//PWA//RU',
      `X-WR-CALNAME:${friend.name}`
    ];
    for (let i = 0; i < 60; i++) {
      const ymd = addDaysYmd(startYmd, i);
      const compact = ymd.replace(/-/g, '');
      const sched = resolveFriendDayLocal(friend, ymd);
      sched.intervals.forEach((iv, idx) => {
        if (iv.status === 'free') return;
        const sh = String(Math.floor(iv.start_minute / 60)).padStart(2, '0');
        const sm = String(iv.start_minute % 60).padStart(2, '0');
        const eYmd = iv.end_minute >= 1440 ? addDaysYmd(ymd, 1).replace(/-/g, '') : compact;
        const eh = iv.end_minute >= 1440 ? '00' : String(Math.floor(iv.end_minute / 60)).padStart(2, '0');
        const em = iv.end_minute >= 1440 ? '00' : String(iv.end_minute % 60).padStart(2, '0');
        lines.push('BEGIN:VEVENT');
        lines.push(`UID:${friend.id}-${compact}-${idx}@tempo`);
        lines.push(`DTSTART:${compact}T${sh}${sm}00`);
        lines.push(`DTEND:${eYmd}T${eh}${em}00`);
        lines.push(`SUMMARY:${friend.name} — ${iv.label}`);
        lines.push('END:VEVENT');
      });
    }
    lines.push('END:VCALENDAR');
    const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/calendar;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${friend.id}.ics`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }

  async function fetchExternalIcsViaWorkerOrDirect(rawUrl) {
    const normalized = rawUrl.replace(/^webcal:\/\//i, 'https://');
    const wf = window.ObsSync?.loadWorkerConfig?.();
    if (wf?.url) {
      const qs = `?url=${encodeURIComponent(normalized)}`;
      const res = await window.ObsSync.workerFetch(`/ics-proxy${qs}`);
      return typeof res === 'string' ? res : String(res);
    }
    const resp = await fetch(normalized);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.text();
  }

  function updateNotifyBtnUi() {
    const btn = document.getElementById('btn-cal-notify');
    if (!btn) return;
    btn.classList.toggle('primary', notifyEnabled);
    btn.innerHTML = `${window.ObsIcons.svg('clock', 14)} ${notifyEnabled ? 'Напоминания вкл' : 'Напомнить'}`;
  }

  function fireReminder(key, title, body) {
    if (notifiedKeys.has(key)) return;
    notifiedKeys.add(key);
    window.ObsApp?.showToast(`${title}: ${body}`);
    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification(title, { body });
      } catch {}
    }
  }

  function checkCalendarNotifications() {
    if (!notifyEnabled || profiles.length === 0) return;
    const now = new Date();
    const today = toYmd(now);
    const nowMin = now.getHours() * 60 + now.getMinutes();

    const me = getSelfProfile();
    for (const ev of me.events || []) {
      if (ev.all_day || ev.status === 'free' || !ev.start?.includes('T')) continue;
      if (!eventMatchesDate(ev, today)) continue;
      const startM = parseHhmm(ev.start.slice(11, 16));
      if (startM !== null && startM - nowMin >= 1 && startM - nowMin <= 15) {
        fireReminder(`me:${today}:${ev.id}`, 'Скоро событие', `Через ${startM - nowMin} мин: ${ev.title} (${ev.start.slice(11, 16)})`);
      }
    }

    for (const st of nowStatuses || []) {
      if (st.is_self || st.is_free_now) continue;
      if (st.next_change_in_minutes !== null && st.next_change_in_minutes >= 1 && st.next_change_in_minutes <= 15) {
        fireReminder(`fr:${today}:${st.friend_id}:${st.status_until}`, `${st.name} скоро освободится`, `Через ${st.next_change_in_minutes} мин (в ${st.status_until})`);
      }
    }
  }

  async function addQuickDailyTask() {
    const inp = document.getElementById('agenda-quick-task-input');
    const text = inp?.value.trim();
    if (!text || !window.ObsApp) return;
    inp.value = '';
    const dailyPath = `Daily/${selectedDate}.md`;

    let doc = null;
    try {
      doc = await window.ObsDB.getNote(dailyPath);
      if (!doc) {
        doc = await window.ObsSync.apiFetch(`/api/notes/item?path=${encodeURIComponent(dailyPath)}`).catch(() => null);
      }
      if (!doc) {
        doc = await window.ObsSync.apiFetch('/api/notes/daily', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ date: selectedDate })
        });
      }
    } catch {
      doc = await window.ObsDB.getNote(dailyPath);
    }

    const baseContent = doc?.content
      ? doc.content.trimEnd()
      : `---\ntags: [daily]\ndate: ${selectedDate}\n---\n\n# План на ${selectedDate}\n\n## Задачи`;
    const newContent = `${baseContent}\n- [ ] ${text}\n`;

    try {
      const saved = await window.ObsSync.apiFetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: dailyPath, content: newContent, base_hash: doc?.meta?.hash || null })
      });
      await window.ObsDB.putNote(saved);
      await window.ObsApp.refreshMetadataOnly();
    } catch (err) {
      if (err.isOffline) {
        const localMeta = window.ObsMarkdown.extractLocalMeta(dailyPath, newContent);
        localMeta.hash = doc?.meta?.hash || null;
        await window.ObsDB.putNote({ meta: localMeta, content: newContent, backlinks: [], outgoing_links: [] });
        await window.ObsDB.queueNoteChange({
          path: dailyPath,
          content: newContent,
          deleted: false,
          base_hash: doc?.meta?.hash || null,
          client_updated_at: Date.now()
        });
        await window.ObsSync.refreshPendingBadge();
        window.ObsGDrive?.scheduleAutoSync?.();
      }
    }
    await renderSelectedAgenda();
    window.ObsApp.showToast('Задача добавлена в заметку дня');
  }

  function openDailyNoteForSelectedDate() {
    window.ObsSync.apiFetch('/api/notes/daily', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: selectedDate })
    })
      .then(async (doc) => {
        await window.ObsDB.putNote(doc);
        await window.ObsApp?.refreshMetadataOnly();
        await window.ObsApp?.openNote(doc.meta.path);
        window.ObsApp?.switchView('notes');
      })
      .catch(async () => {
        await window.ObsApp?.createOrOpenWikilink(`Daily/${selectedDate}`);
        window.ObsApp?.switchView('notes');
      });
  }

  function bindEvents() {
    document.querySelectorAll('.cal-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.cal-tab').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.cal-tab-pane').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById(`cal-tab-${btn.dataset.calTab}`)?.classList.add('active');
      });
    });

    document.querySelectorAll('[data-cal-scale]').forEach((btn) => {
      btn.addEventListener('click', () => {
        calScale = btn.dataset.calScale;
        document.querySelectorAll('[data-cal-scale]').forEach((b) => b.classList.toggle('active', b === btn));
        renderDatesGrid();
      });
    });

    document.querySelectorAll('[data-tl-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        tlMode = btn.dataset.tlMode;
        renderDayTimeline();
      });
    });

    document.getElementById('tl-group-filter')?.addEventListener('click', (e) => {
      const pill = e.target.closest('[data-tl-group]');
      if (!pill) return;
      tlGroupFilter = pill.dataset.tlGroup;
      renderDayTimeline();
    });

    document.getElementById('ev-recurrence')?.addEventListener('change', (e) => {
      const wrap = document.getElementById('ev-recurrence-until-wrap');
      if (wrap) wrap.classList.toggle('hidden', !e.target.value);
    });

    document.getElementById('btn-cal-prev')?.addEventListener('click', () => {
      if (calScale === 'week') {
        selectedDate = addDaysYmd(selectedDate, -7);
      } else {
        monthCursor = new Date(monthCursor.getFullYear(), monthCursor.getMonth() - 1, 1);
      }
      renderDatesGrid();
      renderSelectedAgenda();
      renderDayTimeline();
    });
    document.getElementById('btn-cal-next')?.addEventListener('click', () => {
      if (calScale === 'week') {
        selectedDate = addDaysYmd(selectedDate, 7);
      } else {
        monthCursor = new Date(monthCursor.getFullYear(), monthCursor.getMonth() + 1, 1);
      }
      renderDatesGrid();
      renderSelectedAgenda();
      renderDayTimeline();
    });
    document.getElementById('btn-cal-today')?.addEventListener('click', () => {
      const now = new Date();
      selectedDate = toYmd(now);
      monthCursor = new Date(now.getFullYear(), now.getMonth(), 1);
      renderDatesGrid();
      renderSelectedAgenda();
      renderDayTimeline();
    });
    document.getElementById('cal-person-filter')?.addEventListener('change', renderDatesGrid);

    document.getElementById('btn-day-prev')?.addEventListener('click', () => {
      selectedDate = addDaysYmd(selectedDate, -1);
      const dt = parseYmd(selectedDate);
      monthCursor = new Date(dt.getFullYear(), dt.getMonth(), 1);
      renderDatesGrid();
      renderSelectedAgenda();
      renderDayTimeline();
    });
    document.getElementById('btn-day-next')?.addEventListener('click', () => {
      selectedDate = addDaysYmd(selectedDate, 1);
      const dt = parseYmd(selectedDate);
      monthCursor = new Date(dt.getFullYear(), dt.getMonth(), 1);
      renderDatesGrid();
      renderSelectedAgenda();
      renderDayTimeline();
    });

    document.getElementById('cal-dates-grid')?.addEventListener('click', (e) => {
      const addBtn = e.target.closest('[data-plan-date]');
      if (addBtn) {
        e.stopPropagation();
        selectedDate = addBtn.dataset.planDate;
        renderDatesGrid();
        renderSelectedAgenda();
        renderDayTimeline();
        openEventModal('me', selectedDate);
        return;
      }
      const cell = e.target.closest('.month-cell[data-cal-date]');
      if (!cell) return;
      selectedDate = cell.dataset.calDate;
      renderDatesGrid();
      renderSelectedAgenda();
      renderDayTimeline();
    });

    document.getElementById('btn-plan-self')?.addEventListener('click', () => openEventModal('me', selectedDate));
    document.getElementById('btn-agenda-add-self')?.addEventListener('click', () => openEventModal('me', selectedDate));
    document.getElementById('btn-agenda-open-daily')?.addEventListener('click', openDailyNoteForSelectedDate);
    document.getElementById('btn-add-friend-top')?.addEventListener('click', () => openFriendModal(null));
    document.getElementById('btn-add-friend')?.addEventListener('click', () => openFriendModal(null));

    // Delegated clicks inside Agenda & Calendar view
    document.getElementById('view-calendar')?.addEventListener('click', (e) => {
      if (e.target.closest('#link-open-daily-inline')) {
        e.preventDefault();
        openDailyNoteForSelectedDate();
        return;
      }
      const delMy = e.target.closest('[data-del-my-ev]');
      if (delMy) {
        deleteFriendEventById(getSelfProfile().id, delMy.dataset.delMyEv);
        return;
      }
      const bookBtn = e.target.closest('[data-book-slot]');
      if (bookBtn) {
        openEventModal('me', bookBtn.dataset.bookSlot, bookBtn.dataset.bookStart, bookBtn.dataset.bookEnd);
        return;
      }
      const editBtn = e.target.closest('[data-edit-friend]');
      if (editBtn) {
        openFriendModal(editBtn.dataset.editFriend);
        return;
      }
      const pNoteBtn = e.target.closest('[data-open-person-note]');
      if (pNoteBtn) {
        openPersonNote(pNoteBtn.dataset.openPersonNote);
        return;
      }
      const expIcsBtn = e.target.closest('[data-export-ics]');
      if (expIcsBtn) {
        const fid = expIcsBtn.dataset.exportIcs;
        if (window.ObsSync?.isServerlessMode?.()) {
          const f = profiles.find((x) => x.id === fid);
          if (f) exportFriendIcsLocal(f);
        } else {
          window.open(`/api/calendar/export-ics/${encodeURIComponent(fid)}`, '_blank');
        }
        return;
      }
      const evBtn = e.target.closest('[data-quick-event]');
      if (evBtn) {
        openEventModal(evBtn.dataset.quickEvent, evBtn.dataset.eventDate || selectedDate);
        return;
      }
      const dayOffBtn = e.target.closest('[data-quick-dayoff]');
      if (dayOffBtn) {
        const fid = dayOffBtn.dataset.quickDayoff;
        const ev = {
          id: `ev-${Date.now()}`,
          title: 'Отгул / Выходной',
          start: selectedDate,
          end: selectedDate,
          all_day: true,
          status: 'free',
          source: 'manual'
        };
        window.ObsSync.apiFetch(`/api/friends/${encodeURIComponent(fid)}/events`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(ev)
        })
          .then(() => {
            refreshData();
            window.ObsApp?.showToast('Отгул добавлен на выбранный день');
          })
          .catch(async (err) => {
            if (err.isOffline) {
              const f = profiles.find((x) => x.id === fid);
              if (f) {
                const updated = { ...f, events: [...(f.events || []), ev], updated_at: Date.now() };
                await window.ObsDB.putFriend(updated);
                await window.ObsDB.queueFriendOp({ id: updated.id, friend: updated, deleted: false });
                await window.ObsSync.refreshPendingBadge();
                profiles = await window.ObsDB.getAllFriends();
                nowStatuses = computeNowLocal();
                renderAllViews();
                window.ObsGDrive?.scheduleAutoSync?.();
                window.ObsApp?.showToast('Отгул добавлен локально');
              }
            } else {
              window.ObsApp?.showToast('Не удалось добавить отгул');
            }
          });
      }
    });

    document.getElementById('agenda-friends-filter')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ag-filter]');
      if (!btn) return;
      agendaFriendsFilter = btn.dataset.agFilter;
      document.querySelectorAll('#agenda-friends-filter .pill').forEach((p) => p.classList.toggle('active', p === btn));
      renderSelectedAgenda();
    });

    document.getElementById('fr-color-swatches')?.addEventListener('click', (e) => {
      const sw = e.target.closest('[data-swatch]');
      if (!sw) return;
      document.getElementById('fr-color').value = sw.dataset.swatch;
      document.querySelectorAll('#fr-color-swatches .swatch').forEach((s) => s.classList.toggle('active', s === sw));
    });

    document.getElementById('ev-title-chips')?.addEventListener('click', (e) => {
      const ch = e.target.closest('[data-ev-preset-title]');
      if (!ch) return;
      document.getElementById('ev-title').value = ch.dataset.evPresetTitle;
      if (ch.dataset.evPresetStatus) {
        document.getElementById('ev-status').value = ch.dataset.evPresetStatus;
      }
    });

    document.querySelectorAll('[data-ev-time]').forEach((b) => {
      b.addEventListener('click', () => {
        const val = b.dataset.evTime;
        const ymd = (document.getElementById('ev-start-date').value || selectedDate).slice(0, 10);
        const allDayCb = document.getElementById('ev-all-day');
        if (val === 'allday') {
          allDayCb.checked = true;
          document.getElementById('ev-start-date').value = ymd;
          document.getElementById('ev-end-date').value = ymd;
        } else {
          allDayCb.checked = false;
          const [s, e] = val.split('-');
          document.getElementById('ev-start').value = `${ymd}T${s}`;
          document.getElementById('ev-end').value = `${ymd}T${e}`;
        }
        toggleEventAllDay();
      });
    });

    document.getElementById('agenda-daily-tasks')?.addEventListener('change', (e) => {
      const cb = e.target.closest('input[data-daily-task-path]');
      if (cb) {
        toggleDailyNoteTask(cb.dataset.dailyTaskPath, Number(cb.dataset.dailyTaskLine), cb.checked);
      }
    });

    document.getElementById('btn-find-mutual')?.addEventListener('click', findMutualSlots);
    document.getElementById('btn-copy-mutual-slots')?.addEventListener('click', copyMutualSlotsForChat);
    document.querySelectorAll('[data-mutual-preset]').forEach((b) => {
      b.addEventListener('click', () => applyMutualPreset(b.dataset.mutualPreset));
    });
    document.getElementById('mutual-slots-list')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-meeting-date]');
      if (!btn) return;
      const d = btn.dataset.meetingDate;
      const t = btn.dataset.meetingTime;
      const names = btn.dataset.meetingNames;
      const path = `Встречи/${d} Встреча.md`;
      const content = `---\ntags: [meeting]\ndate: ${d}\ntime: "${t}"\n---\n\n# Встреча ${d} (${t})\n\n## Участники\n- ${names ? names.split(', ').join('\n- ') : ''}\n\n## План\n- [ ] \n`;
      await window.ObsApp?.createAndOpenNote(path, content);
      window.ObsApp?.switchView('notes');
    });

    // Multi-job Friend Modal Events
    document.getElementById('btn-close-friend-modal')?.addEventListener('click', () => {
      document.getElementById('modal-friend').classList.add('hidden');
    });
    document.querySelectorAll('[data-add-job]').forEach((b) => {
      b.addEventListener('click', () => {
        editingRules.push(createJobPreset(b.dataset.addJob));
        renderRulesEditor();
      });
    });

    document.getElementById('fr-rules-list')?.addEventListener('input', (e) => {
      const t = e.target;
      const syncWeeklyRanges = (rIdx) => {
        const card = document.querySelector(`.job-rule-card[data-rule-idx="${rIdx}"]`);
        const rule = editingRules[rIdx];
        if (!card || !rule) return;
        const ws = card.querySelector(`[data-rule-wk-start="${rIdx}"]`)?.value || '09:00';
        const we = card.querySelector(`[data-rule-wk-end="${rIdx}"]`)?.value || '18:00';
        const bs = card.querySelector(`[data-rule-brk-start="${rIdx}"]`)?.value || '';
        const be = card.querySelector(`[data-rule-brk-end="${rIdx}"]`)?.value || '';
        const lbl = rule.name || 'Работа';
        if (bs && be && bs > ws && be < we && be > bs) {
          rule.ranges = [
            { start: ws, end: bs, label: lbl, status: 'busy' },
            { start: be, end: we, label: lbl, status: 'busy' }
          ];
        } else {
          rule.ranges = [{ start: ws, end: we, label: lbl, status: 'busy' }];
        }
      };

      if (t.dataset.ruleName !== undefined) {
        editingRules[Number(t.dataset.ruleName)].name = t.value;
      } else if (t.dataset.ruleWkStart !== undefined) {
        syncWeeklyRanges(Number(t.dataset.ruleWkStart));
      } else if (t.dataset.ruleWkEnd !== undefined) {
        syncWeeklyRanges(Number(t.dataset.ruleWkEnd));
      } else if (t.dataset.ruleBrkStart !== undefined) {
        syncWeeklyRanges(Number(t.dataset.ruleBrkStart));
      } else if (t.dataset.ruleBrkEnd !== undefined) {
        syncWeeklyRanges(Number(t.dataset.ruleBrkEnd));
      } else if (t.dataset.ruleAnchor !== undefined) {
        editingRules[Number(t.dataset.ruleAnchor)].anchor_date = t.value;
      } else if (t.dataset.cycDayLbl !== undefined) {
        const [rIdx, dIdx] = t.dataset.cycDayLbl.split(':').map(Number);
        const day = editingRules[rIdx]?.pattern?.[dIdx];
        if (day) {
          day.label = t.value;
          if (day.ranges?.[0]) day.ranges[0].label = t.value;
        }
      } else if (t.dataset.cycDayStart !== undefined) {
        const [rIdx, dIdx] = t.dataset.cycDayStart.split(':').map(Number);
        if (editingRules[rIdx]?.pattern?.[dIdx]?.ranges?.[0]) {
          editingRules[rIdx].pattern[dIdx].ranges[0].start = t.value;
        }
      } else if (t.dataset.cycDayEnd !== undefined) {
        const [rIdx, dIdx] = t.dataset.cycDayEnd.split(':').map(Number);
        if (editingRules[rIdx]?.pattern?.[dIdx]?.ranges?.[0]) {
          editingRules[rIdx].pattern[dIdx].ranges[0].end = t.value;
        }
      }
    });

    document.getElementById('fr-rules-list')?.addEventListener('change', (e) => {
      const t = e.target;
      if (t.dataset.ruleDay !== undefined) {
        const [rIdx, dNum] = t.dataset.ruleDay.split(':').map(Number);
        const rule = editingRules[rIdx];
        if (!rule) return;
        const set = new Set(rule.days || []);
        if (t.checked) set.add(dNum);
        else set.delete(dNum);
        rule.days = Array.from(set).sort((a, b) => a - b);
      }
    });

    document.getElementById('fr-rules-list')?.addEventListener('click', (e) => {
      const delRule = e.target.closest('[data-del-rule]');
      if (delRule) {
        editingRules.splice(Number(delRule.dataset.delRule), 1);
        renderRulesEditor();
        return;
      }
      const addWork = e.target.closest('[data-add-cyc-work]');
      if (addWork) {
        editingRules[Number(addWork.dataset.addCycWork)]?.pattern?.push({
          label: 'Смена',
          ranges: [{ start: '09:00', end: '21:00', label: 'Смена', status: 'busy' }]
        });
        renderRulesEditor();
        return;
      }
      const addOff = e.target.closest('[data-add-cyc-off]');
      if (addOff) {
        editingRules[Number(addOff.dataset.addCycOff)]?.pattern?.push({ label: 'Выходной', ranges: [] });
        renderRulesEditor();
        return;
      }
      const delDay = e.target.closest('[data-del-cyc-day]');
      if (delDay) {
        const [rIdx, dIdx] = delDay.dataset.delCycDay.split(':').map(Number);
        editingRules[rIdx]?.pattern?.splice(dIdx, 1);
        renderRulesEditor();
      }
    });

    document.getElementById('btn-fr-add-event')?.addEventListener('click', () => {
      const title = prompt('Название события (например: Отгул или Отпуск):', 'Отгул');
      if (!title) return;
      const isFree = confirm('ОК — человек СВОБОДЕН (отгул/отпуск); Отмена — ЗАНЯТ.');
      const ymd = selectedDate || toYmd(new Date());
      const start = prompt('Начало (ГГГГ-ММ-ДДTЧЧ:ММ):', `${ymd}T09:00`);
      const end = prompt('Конец (ГГГГ-ММ-ДДTЧЧ:ММ):', `${ymd}T18:00`);
      if (!start || !end) return;
      editingEvents.push({
        id: `ev-${Date.now()}`,
        title,
        start,
        end,
        all_day: false,
        status: isFree ? 'free' : 'busy',
        source: 'manual'
      });
      renderFriendEventsEditor();
    });

    document.getElementById('fr-events-list')?.addEventListener('click', (e) => {
      const del = e.target.closest('[data-del-ev-idx]');
      if (!del) return;
      editingEvents.splice(Number(del.dataset.delEvIdx), 1);
      renderFriendEventsEditor();
    });

    document.getElementById('btn-fr-save')?.addEventListener('click', saveFriendFromModal);
    document.getElementById('btn-fr-open-note')?.addEventListener('click', () => {
      const id = document.getElementById('fr-id').value;
      if (id) openPersonNote(id);
    });
    document.getElementById('btn-agenda-add-task')?.addEventListener('click', addQuickDailyTask);
    document.getElementById('agenda-quick-task-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addQuickDailyTask();
      }
    });
    document.getElementById('btn-fr-export-ics')?.addEventListener('click', () => {
      const id = document.getElementById('fr-id').value;
      if (!id) return;
      if (window.ObsSync?.isServerlessMode?.()) {
        const f = profiles.find((x) => x.id === id);
        if (f) exportFriendIcsLocal(f);
      } else {
        window.open(`/api/calendar/export-ics/${encodeURIComponent(id)}`, '_blank');
      }
    });
    document.getElementById('btn-fr-delete')?.addEventListener('click', async () => {
      const id = document.getElementById('fr-id').value;
      if (!id || id === 'me' || !confirm('Удалить профиль человека?')) return;
      try {
        await window.ObsSync.apiFetch(`/api/friends/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await refreshData();
      } catch (err) {
        if (err.isOffline) {
          await window.ObsDB.deleteFriend(id);
          await window.ObsDB.queueFriendOp({ id, deleted: true });
          await window.ObsSync.refreshPendingBadge();
          profiles = await window.ObsDB.getAllFriends();
          nowStatuses = computeNowLocal();
          renderAllViews();
          window.ObsGDrive?.scheduleAutoSync?.();
        }
      }
      document.getElementById('modal-friend').classList.add('hidden');
    });

    document.getElementById('sidebar-friends-now')?.addEventListener('click', (e) => {
      if (e.target.closest('[data-jump-friend]')) {
        window.ObsApp?.switchView('calendar');
        window.ObsApp?.closeMobileSidebar();
      }
    });

    document.getElementById('btn-close-event-modal')?.addEventListener('click', () => {
      document.getElementById('modal-event').classList.add('hidden');
    });
    document.getElementById('ev-all-day')?.addEventListener('change', toggleEventAllDay);
    document.getElementById('ev-friend-select')?.addEventListener('change', (e) => {
      const p = profiles.find((x) => x.id === e.target.value);
      const isSelf = isSelfProfile(p) || e.target.value === 'me';
      document.getElementById('modal-event-title').textContent = isSelf
        ? 'Запланировать событие для себя'
        : 'Добавить событие или отгул другу';
      updateEventConflictHint();
    });
    for (const fid of ['ev-status', 'ev-start', 'ev-end', 'ev-start-date', 'ev-end-date']) {
      document.getElementById(fid)?.addEventListener('change', updateEventConflictHint);
      document.getElementById(fid)?.addEventListener('input', updateEventConflictHint);
    }
    document.getElementById('btn-save-event')?.addEventListener('click', saveQuickEvent);

    document.getElementById('btn-agenda-copy-summary')?.addEventListener('click', copyDaySummaryText);

    updateNotifyBtnUi();
    document.getElementById('btn-cal-notify')?.addEventListener('click', async () => {
      notifyEnabled = !notifyEnabled;
      localStorage.setItem('obs_cal_notify', notifyEnabled ? '1' : '0');
      if (notifyEnabled && 'Notification' in window && Notification.permission === 'default') {
        try {
          await Notification.requestPermission();
        } catch {}
      }
      updateNotifyBtnUi();
      if (notifyEnabled) {
        checkCalendarNotifications();
        window.ObsApp?.showToast('Напоминания за 15 минут включены');
      } else {
        window.ObsApp?.showToast('Напоминания выключены');
      }
    });

    // Drag-to-Select (and single-click) on 24h timeline tracks
    let tlDrag = null;
    const tlBoard = document.getElementById('timeline-board');
    if (tlBoard) {
      const snapHalfHour = (clientX, rect) => {
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
        return Math.round(ratio * 48) * 30;
      };
      const finishTlDrag = (clientX, cancelled = false) => {
        if (!tlDrag) return;
        const { track, friendId, startMin, moved, selEl, rect } = tlDrag;
        selEl?.remove();
        tlDrag = null;
        if (cancelled) return;
        if (!moved) {
          const h = Math.min(23, Math.floor(startMin / 60));
          const sStr = `${String(h).padStart(2, '0')}:00`;
          const eStr = h >= 22 ? '23:59' : `${String(h + 2).padStart(2, '0')}:00`;
          openEventModal(friendId, selectedDate, sStr, eStr);
          return;
        }
        const curMin = snapHalfHour(clientX, rect);
        let lo = Math.min(startMin, curMin);
        let hi = Math.max(startMin, curMin);
        if (hi - lo < 30) hi = Math.min(1440, lo + 60);
        const sStr = fmtHhmm(Math.min(1410, lo));
        const eStr = hi >= 1440 ? '23:59' : fmtHhmm(hi);
        openEventModal(friendId, selectedDate, sStr, eStr);
      };

      tlBoard.addEventListener('click', (e) => {
        const dayHdr = e.target.closest('[data-wk-select-day]');
        if (dayHdr) {
          selectedDate = dayHdr.dataset.wkSelectDay;
          renderDatesGrid();
          renderSelectedAgenda();
          renderDayTimeline();
          return;
        }
        const wkCell = e.target.closest('.wk-cell[data-wk-date]');
        if (!wkCell || document.body.classList.contains('guest-mode')) return;
        const ymd = wkCell.dataset.wkDate;
        const h = Number(wkCell.dataset.wkHour);
        const sStr = `${String(h).padStart(2, '0')}:00`;
        const eStr = h >= 23 ? '23:59' : `${String(h + 1).padStart(2, '0')}:00`;
        selectedDate = ymd;
        renderDatesGrid();
        renderSelectedAgenda();
        openEventModal('me', ymd, sStr, eStr);
      });

      tlBoard.addEventListener('pointerdown', (e) => {
        const track = e.target.closest('.tl-track[data-tl-track]');
        if (!track || document.body.classList.contains('guest-mode')) return;
        const rect = track.getBoundingClientRect();
        const startMin = snapHalfHour(e.clientX, rect);
        const selEl = document.createElement('div');
        selEl.className = 'tl-drag-sel hidden';
        track.appendChild(selEl);
        track.setPointerCapture?.(e.pointerId);
        tlDrag = {
          track,
          friendId: track.dataset.tlTrack,
          startX: e.clientX,
          startMin,
          moved: false,
          selEl,
          rect
        };
      });

      tlBoard.addEventListener('pointermove', (e) => {
        if (!tlDrag) return;
        if (Math.abs(e.clientX - tlDrag.startX) >= 6) tlDrag.moved = true;
        if (!tlDrag.moved) return;
        const curMin = snapHalfHour(e.clientX, tlDrag.rect);
        const lo = Math.min(tlDrag.startMin, curMin);
        const hi = Math.max(tlDrag.startMin, curMin);
        const leftPct = (lo / 1440) * 100;
        const widthPct = Math.max(2, ((hi - lo) / 1440) * 100);
        tlDrag.selEl.classList.remove('hidden');
        tlDrag.selEl.style.left = `${leftPct}%`;
        tlDrag.selEl.style.width = `${widthPct}%`;
        tlDrag.selEl.textContent = hi > lo ? `${fmtHhmm(lo)}–${hi >= 1440 ? '24:00' : fmtHhmm(hi)}` : fmtHhmm(lo);
      });

      tlBoard.addEventListener('pointerup', (e) => finishTlDrag(e.clientX, false));
      tlBoard.addEventListener('pointercancel', (e) => finishTlDrag(e.clientX, true));
    }

    // ICS import & refresh (supports Rust server AND Serverless browser/Worker mode)
    document.getElementById('btn-refresh-ics')?.addEventListener('click', async () => {
      try {
        const res = await window.ObsSync.apiFetch('/api/calendar/refresh-ics', { method: 'POST' });
        await refreshData();
        window.ObsApp?.showToast(`Обновлено подписок: ${res.profiles_updated} (событий: ${res.events_loaded})`);
      } catch (err) {
        if (err.isOffline) {
          let updatedProfiles = 0;
          let totalEvents = 0;
          for (const f of profiles) {
            if (!Array.isArray(f.ics_urls) || f.ics_urls.length === 0) continue;
            const kept = (f.events || []).filter((e) => !e.source?.startsWith('ics'));
            const added = [];
            for (const u of f.ics_urls) {
              try {
                const txt = await fetchExternalIcsViaWorkerOrDirect(u);
                added.push(...parseIcsEventsLocal(txt, 120, 'ics'));
              } catch {}
            }
            if (added.length > 0) {
              const updated = { ...f, events: [...kept, ...added], updated_at: Date.now() };
              await window.ObsDB.putFriend(updated);
              await window.ObsDB.queueFriendOp({ id: updated.id, friend: updated, deleted: false });
              updatedProfiles++;
              totalEvents += added.length;
            }
          }
          if (updatedProfiles > 0) {
            await window.ObsSync.refreshPendingBadge();
            profiles = await window.ObsDB.getAllFriends();
            nowStatuses = computeNowLocal();
            renderAllViews();
            window.ObsGDrive?.scheduleAutoSync?.();
            window.ObsApp?.showToast(`Обновлено подписок (облако): ${updatedProfiles} (событий: ${totalEvents})`);
          } else {
            window.ObsApp?.showToast('Подписки не обновлены (укажите Cloudflare Worker URL для обхода CORS)');
          }
        } else {
          window.ObsApp?.showToast(`Ошибка обновления .ics: ${err.message}`);
        }
      }
    });
    document.getElementById('btn-open-ics-import')?.addEventListener('click', () => {
      populateFriendSelectors();
      document.getElementById('modal-ics').classList.remove('hidden');
    });
    document.getElementById('btn-close-ics-modal')?.addEventListener('click', () => {
      document.getElementById('modal-ics').classList.add('hidden');
    });
    document.getElementById('ics-file-input')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (file) document.getElementById('ics-text-input').value = await file.text();
    });
    document.getElementById('btn-do-import-ics')?.addEventListener('click', async () => {
      const friendId = document.getElementById('ics-friend-select').value;
      const icsContent = document.getElementById('ics-text-input').value.trim();
      const icsUrl = document.getElementById('ics-url-input').value.trim();
      const replace = document.getElementById('ics-replace').checked;
      try {
        const res = await window.ObsSync.apiFetch('/api/calendar/import-ics', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            friend_id: friendId,
            ics_content: icsContent || null,
            ics_url: icsUrl || null,
            replace_ics_events: replace
          })
        });
        document.getElementById('modal-ics').classList.add('hidden');
        await refreshData();
        window.ObsApp?.showToast(`Импортировано событий из .ics: ${res.imported}`);
      } catch (err) {
        if (err.isOffline) {
          try {
            const friend = profiles.find((p) => p.id === friendId) || getSelfProfile();
            const rawText = icsContent || (icsUrl ? await fetchExternalIcsViaWorkerOrDirect(icsUrl) : '');
            if (!rawText) throw new Error('Вставьте текст/файл .ics или укажите URL');
            const parsed = parseIcsEventsLocal(rawText, 120, 'ics');
            const baseEvents = replace ? (friend.events || []).filter((e) => !e.source?.startsWith('ics')) : (friend.events || []);
            const nextUrls = icsUrl && !(friend.ics_urls || []).includes(icsUrl) ? [...(friend.ics_urls || []), icsUrl] : (friend.ics_urls || []);
            const updated = { ...friend, events: [...baseEvents, ...parsed], ics_urls: nextUrls, updated_at: Date.now() };
            await window.ObsDB.putFriend(updated);
            await window.ObsDB.queueFriendOp({ id: updated.id, friend: updated, deleted: false });
            await window.ObsSync.refreshPendingBadge();
            profiles = await window.ObsDB.getAllFriends();
            nowStatuses = computeNowLocal();
            renderAllViews();
            window.ObsGDrive?.scheduleAutoSync?.();
            document.getElementById('modal-ics').classList.add('hidden');
            window.ObsApp?.showToast(`Импортировано локально из .ics: ${parsed.length}`);
          } catch (localErr) {
            window.ObsApp?.showToast(`Ошибка .ics: ${localErr.message}`);
          }
        } else {
          window.ObsApp?.showToast(`Ошибка импорта .ics: ${err.message}`);
        }
      }
    });

    setInterval(() => {
      updateClock();
      nowStatuses = computeNowLocal();
      checkCalendarNotifications();
      if (document.getElementById('view-calendar')?.classList.contains('active')) {
        renderDayTimeline();
      }
    }, 60000);
  }

  return { refreshData, buildDaySummaryText, getTodayOverview, parseIcsEventsLocal, bindEvents };
})();
