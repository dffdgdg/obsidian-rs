window.ObsSync = (() => {
  let online = true;
  let serverlessMode = false;
  let deferredInstallPrompt = null;

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    const btn = document.getElementById('btn-install-pwa');
    if (btn) btn.style.display = 'inline-flex';
  });

  function refreshConnectionPill() {
    const pill = document.getElementById('conn-pill');
    const dot = document.getElementById('mobile-conn-dot');
    if (serverlessMode) {
      const gdOk = window.ObsGDrive?.isAuthorized?.();
      const ghOk = Boolean(localStorage.getItem('obs_gh_repo') && localStorage.getItem('obs_gh_token'));
      const isConnected = Boolean(navigator.onLine && (gdOk || ghOk));
      const label = !navigator.onLine
        ? 'Оффлайн (локальный кэш)'
        : gdOk
          ? 'Google Диск подключён'
          : ghOk
            ? 'GitHub Sync подключён'
            : 'Локально (облако не подключено)';
      if (pill) {
        pill.className = `conn-pill-dot ${isConnected ? 'online' : 'offline'}`;
        pill.textContent = '';
        pill.title = label;
      }
      if (dot) dot.className = `conn-dot ${isConnected ? 'online' : 'offline'}`;
      return;
    }

    const label = online ? 'Локальный сервер подключён' : 'Оффлайн (локальный кэш)';
    if (pill) {
      pill.className = `conn-pill-dot ${online ? 'online' : 'offline'}`;
      pill.textContent = '';
      pill.title = label;
    }
    if (dot) {
      dot.className = `conn-dot ${online ? 'online' : 'offline'}`;
    }
  }

  function setOnlineState(isOnline) {
    online = isOnline;
    refreshConnectionPill();
  }

  async function detectBackendMode() {
    if (serverlessMode || window.Capacitor?.isNativePlatform?.() || window.__TAURI__ || window.__TAURI_INTERNALS__) {
      serverlessMode = true;
      online = false;
      refreshConnectionPill();
      return true;
    }
    try {
      const ctrl = new AbortController();
      const tid = setTimeout(() => ctrl.abort(), 1600);
      const healthUrl = new URL('api/health', window.location.href).toString();
      const resp = await fetch(healthUrl, { signal: ctrl.signal, cache: 'no-store' });
      clearTimeout(tid);
      if (resp.ok) {
        const txt = (await resp.text()).trim();
        if (txt === 'ok') {
          serverlessMode = false;
          setOnlineState(true);
          return false;
        }
      }
    } catch {}
    serverlessMode = true;
    online = false;
    refreshConnectionPill();
    return true;
  }

  async function apiFetch(url, options = {}) {
    if (serverlessMode) {
      throw new OfflineError('Serverless mode');
    }
    try {
      const resp = await fetch(url, options);
      setOnlineState(true);
      if (!resp.ok) {
        let msg = `HTTP ${resp.status}`;
        try {
          const j = await resp.json();
          if (j.message) msg = j.message;
        } catch {}
        throw new Error(msg);
      }
      const ct = resp.headers.get('content-type') || '';
      if (ct.includes('application/json')) return await resp.json();
      return await resp.text();
    } catch (err) {
      if (err.name === 'TypeError' || !navigator.onLine) {
        setOnlineState(false);
        throw new OfflineError(err.message);
      }
      throw err;
    }
  }

  class OfflineError extends Error {
    constructor(msg) {
      super(msg || 'Offline');
      this.isOffline = true;
    }
  }

  async function refreshPendingBadge() {
    const [pNotes, pFriends, pAtts] = await Promise.all([
      window.ObsDB.getPendingNotes(),
      window.ObsDB.getPendingFriends(),
      window.ObsDB.getPendingAttachments()
    ]);
    const total = pNotes.length + pFriends.length + pAtts.length;
    const badge = document.getElementById('pending-badge');
    const qCount = document.getElementById('sync-queue-count');
    if (badge) {
      badge.textContent = String(total);
      badge.classList.toggle('hidden', total === 0);
    }
    if (qCount) qCount.textContent = String(total);
    return total;
  }

  async function syncWithServer() {
    const logEl = document.getElementById('sync-status-log');
    const logs = [];
    try {
      // 1) Upload queued offline images first and remap placeholder paths inside queued notes
      const pendingAtts = await window.ObsDB.getPendingAttachments();
      const pathRemap = new Map();
      for (const att of pendingAtts) {
        try {
          const blob = await (await fetch(att.dataUrl)).blob();
          const form = new FormData();
          form.append('file', blob, att.filename || 'image.png');
          const res = await apiFetch('/api/attachments', { method: 'POST', body: form });
          if (res?.path && att.placeholderPath) {
            pathRemap.set(att.placeholderPath, res.path);
          }
          await window.ObsDB.deletePendingAttachment(att.id, att.placeholderPath);
        } catch (err) {
          if (err.isOffline) throw err;
        }
      }
      if (pathRemap.size > 0) {
        logs.push(`Медиафайлы: загружено ${pathRemap.size}`);
        const curPending = await window.ObsDB.getPendingNotes();
        for (const ch of curPending) {
          if (!ch.content) continue;
          let updatedContent = ch.content;
          for (const [oldP, newP] of pathRemap.entries()) {
            updatedContent = updatedContent.split(oldP).join(newP);
          }
          if (updatedContent !== ch.content) {
            ch.content = updatedContent;
            await window.ObsDB.queueNoteChange(ch);
          }
        }
      }

      const pendingNotes = await window.ObsDB.getPendingNotes();
      if (pendingNotes.length > 0) {
        const res = await apiFetch('/api/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ changes: pendingNotes })
        });
        await window.ObsDB.clearPendingNotes();
        await window.ObsDB.replaceAllNotes(res.notes || []);
        logs.push(`Заметки: применено ${res.applied.length}, удалено ${res.deleted.length}, конфликтов ${res.conflicts.length}`);
        if (res.conflicts.length > 0) {
          for (const c of res.conflicts) {
            logs.push(`⚠️ Конфликт: ${c.original_path} -> сохранена копия ${c.conflict_path}`);
          }
        }
      } else {
        const allDocs = await apiFetch('/api/notes/all');
        await window.ObsDB.replaceAllNotes(allDocs);
        logs.push(`Загружено заметок с сервера: ${allDocs.length}`);
      }

      const pendingFriends = await window.ObsDB.getPendingFriends();
      for (const op of pendingFriends) {
        if (op.deleted) {
          await apiFetch(`/api/friends/${encodeURIComponent(op.id)}`, { method: 'DELETE' }).catch(() => {});
        } else if (op.friend) {
          await apiFetch('/api/friends', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(op.friend)
          });
        }
      }
      if (pendingFriends.length > 0) {
        await window.ObsDB.clearPendingFriends();
        logs.push(`Друзья: отправлено изменений ${pendingFriends.length}`);
      }

      const freshFriends = await apiFetch('/api/friends');
      await window.ObsDB.replaceAllFriends(freshFriends);
      logs.push(`Календарь: загружено профилей ${freshFriends.length}`);

      await refreshPendingBadge();
      if (pathRemap.size > 0) {
        await window.ObsApp?.reloadAll();
      }
      if (logEl) {
        logEl.textContent = logs.join('\n');
        logEl.classList.remove('hidden');
      }
      window.ObsApp?.showToast('Синхронизация завершена');
      return true;
    } catch (err) {
      if (logEl) {
        logEl.textContent = `Ошибка синхронизации: ${err.message}`;
        logEl.classList.remove('hidden');
      }
      window.ObsApp?.showToast('Сервер недоступен — изменения сохранены в оффлайн-очереди');
      return false;
    }
  }

  // --- Direct GitHub REST API Sync (for serverless phone sync) ---
  function loadGhConfig() {
    return {
      repo: localStorage.getItem('obs_gh_repo') || '',
      branch: localStorage.getItem('obs_gh_branch') || 'main',
      token: localStorage.getItem('obs_gh_token') || ''
    };
  }

  function saveGhConfig(repo, branch, token) {
    localStorage.setItem('obs_gh_repo', repo.trim());
    localStorage.setItem('obs_gh_branch', branch.trim() || 'main');
    localStorage.setItem('obs_gh_token', token.trim());
  }

  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  }

  function base64ToUtf8(b64) {
    const bin = atob(b64.replace(/\n/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  async function ghRequest(path, cfg, options = {}) {
    const resp = await fetch(`https://api.github.com/repos/${cfg.repo}${path}`, {
      ...options,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    });
    if (!resp.ok) {
      const txt = await resp.text();
      throw new Error(`GitHub API ${resp.status}: ${txt.slice(0, 180)}`);
    }
    return resp.json();
  }

  function mimeFromPath(path) {
    const ext = (path.split('.').pop() || '').toLowerCase();
    const map = {
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      gif: 'image/gif',
      webp: 'image/webp',
      svg: 'image/svg+xml',
      webm: 'audio/webm',
      ogg: 'audio/ogg',
      m4a: 'audio/mp4',
      mp3: 'audio/mpeg',
      wav: 'audio/wav'
    };
    return map[ext] || 'application/octet-stream';
  }

  function dataUrlToBase64(dataUrl) {
    const idx = String(dataUrl || '').indexOf(',');
    return idx >= 0 ? dataUrl.slice(idx + 1) : String(dataUrl || '');
  }

  const MEDIA_ASSET_RE = /\.(png|jpe?g|gif|webp|svg|webm|ogg|m4a|mp3|wav)$/i;

  async function pullFromGitHub() {
    const cfg = loadGhConfig();
    const logEl = document.getElementById('gh-log-box');
    if (!cfg.repo || !cfg.token) {
      window.ObsApp?.showToast('Укажите owner/repo и GitHub Token');
      return;
    }
    try {
      const ref = await ghRequest(`/git/ref/heads/${encodeURIComponent(cfg.branch)}`, cfg);
      const commitSha = ref.object.sha;
      const commit = await ghRequest(`/git/commits/${commitSha}`, cfg);
      const tree = await ghRequest(`/git/trees/${commit.tree.sha}?recursive=1`, cfg);

      const mdBlobs = (tree.tree || []).filter(
        (t) => t.type === 'blob' && t.path.endsWith('.md') && !t.path.startsWith('.git/')
      );
      const friendBlobs = (tree.tree || []).filter(
        (t) => t.type === 'blob' && t.path.startsWith('.obsidian-rust/friends/') && t.path.endsWith('.json')
      );
      const assetBlobs = (tree.tree || []).filter(
        (t) =>
          t.type === 'blob' &&
          t.path.startsWith('assets/') &&
          MEDIA_ASSET_RE.test(t.path) &&
          Number(t.size || 0) <= 10 * 1024 * 1024
      );

      const loadedNotes = [];
      let lockedCount = 0;
      for (const item of mdBlobs) {
        const blob = await ghRequest(`/git/blobs/${item.sha}`, cfg);
        const raw = base64ToUtf8(blob.content);
        const dec = window.ObsCrypto?.decryptIfEncrypted
          ? await window.ObsCrypto.decryptIfEncrypted(raw)
          : { text: raw, locked: false };
        if (dec.locked) {
          lockedCount++;
          continue;
        }
        const content = dec.text;
        loadedNotes.push({
          meta: window.ObsMarkdown.extractLocalMeta(item.path, content),
          content,
          backlinks: [],
          outgoing_links: []
        });
      }
      if (lockedCount === 0 || loadedNotes.length > 0) {
        await window.ObsDB.replaceAllNotes(loadedNotes);
      }

      const loadedFriends = [];
      for (const item of friendBlobs) {
        const blob = await ghRequest(`/git/blobs/${item.sha}`, cfg);
        try {
          loadedFriends.push(JSON.parse(base64ToUtf8(blob.content)));
        } catch {}
      }
      if (loadedFriends.length > 0) {
        await window.ObsDB.replaceAllFriends(loadedFriends);
      }

      const localMedia = await window.ObsDB.getAllMediaCache();
      const localMediaMap = new Map(localMedia.map((m) => [m.path, m]));
      let pulledAssets = 0;
      for (const item of assetBlobs) {
        if (localMediaMap.get(item.path)?.md5Checksum === item.sha) continue;
        const blob = await ghRequest(`/git/blobs/${item.sha}`, cfg);
        const b64 = String(blob.content || '').replace(/\n/g, '');
        const dataUrl = `data:${mimeFromPath(item.path)};base64,${b64}`;
        await window.ObsDB.putMediaCache(item.path, dataUrl, item.sha);
        pulledAssets++;
      }

      const managedPaths = [
        ...mdBlobs.map((b) => b.path),
        ...friendBlobs.map((b) => b.path),
        ...assetBlobs.map((b) => b.path)
      ];
      await window.ObsDB.setMeta('github_sync_paths', managedPaths);

      if (logEl) {
        logEl.textContent = `Скачано с GitHub (${cfg.repo}@${cfg.branch}): ${loadedNotes.length} заметок, ${loadedFriends.length} друзей, ${pulledAssets} медиа.`;
        logEl.classList.remove('hidden');
      }
      await window.ObsApp?.reloadFromCache();
      await window.ObsCalendar?.refreshData?.();
      window.ObsApp?.showToast('Хранилище скачано с GitHub');
    } catch (err) {
      if (logEl) {
        logEl.textContent = `Ошибка GitHub Pull: ${err.message}`;
        logEl.classList.remove('hidden');
      }
    }
  }

  async function pushToGitHub() {
    const cfg = loadGhConfig();
    const logEl = document.getElementById('gh-log-box');
    if (!cfg.repo || !cfg.token) {
      window.ObsApp?.showToast('Укажите owner/repo и GitHub Token');
      return;
    }
    try {
      // 1) Convert queued offline attachments into real assets/* paths before building tree
      const pendingAtts = await window.ObsDB.getPendingAttachments();
      const pathRemap = new Map();
      const uploadedBlobs = [];
      for (const att of pendingAtts) {
        const safeName = (att.filename || 'file.bin').replace(/[^a-zA-Z0-9._-]/g, '_');
        const realPath = `assets/${Date.now()}_${safeName}`;
        const blobRes = await ghRequest('/git/blobs', cfg, {
          method: 'POST',
          body: JSON.stringify({ content: dataUrlToBase64(att.dataUrl), encoding: 'base64' })
        });
        await window.ObsDB.putMediaCache(realPath, att.dataUrl, blobRes.sha);
        uploadedBlobs.push({ path: realPath, sha: blobRes.sha });
        if (att.placeholderPath) pathRemap.set(att.placeholderPath, realPath);
        await window.ObsDB.deletePendingAttachment(att.id, att.placeholderPath);
      }

      if (pathRemap.size > 0) {
        const cachedNotes = await window.ObsDB.getAllNotes();
        for (const n of cachedNotes) {
          let txt = n.content || '';
          for (const [oldP, newP] of pathRemap.entries()) txt = txt.split(oldP).join(newP);
          if (txt !== n.content) {
            n.content = txt;
            await window.ObsDB.putNote(n);
          }
        }
        const curPending = await window.ObsDB.getPendingNotes();
        for (const ch of curPending) {
          if (!ch.content) continue;
          let txt = ch.content;
          for (const [oldP, newP] of pathRemap.entries()) txt = txt.split(oldP).join(newP);
          if (txt !== ch.content) {
            ch.content = txt;
            await window.ObsDB.queueNoteChange(ch);
          }
        }
      }

      // 2) Fetch current branch HEAD & recursive tree
      const ref = await ghRequest(`/git/ref/heads/${encodeURIComponent(cfg.branch)}`, cfg);
      const parentSha = ref.object.sha;
      const parentCommit = await ghRequest(`/git/commits/${parentSha}`, cfg);
      const baseTreeSha = parentCommit.tree.sha;
      const remoteTree = await ghRequest(`/git/trees/${baseTreeSha}?recursive=1`, cfg);
      const remotePaths = new Set((remoteTree.tree || []).filter((t) => t.type === 'blob').map((t) => t.path));

      const [notes, friends, mediaCache, pendingNotes, pendingFriends, prevManaged] = await Promise.all([
        window.ObsDB.getAllNotes(),
        window.ObsDB.getAllFriends(),
        window.ObsDB.getAllMediaCache(),
        window.ObsDB.getPendingNotes(),
        window.ObsDB.getPendingFriends(),
        window.ObsDB.getMeta('github_sync_paths', [])
      ]);

      const treeEntries = [];
      const nextManagedPaths = new Set();

      for (const n of notes) {
        const payload = window.ObsCrypto?.encryptIfEnabled
          ? await window.ObsCrypto.encryptIfEnabled(n.content || '')
          : (n.content || '');
        treeEntries.push({ path: n.path, mode: '100644', type: 'blob', content: payload });
        nextManagedPaths.add(n.path);
      }
      for (const f of friends) {
        const fPath = `.obsidian-rust/friends/${f.id}.json`;
        treeEntries.push({ path: fPath, mode: '100644', type: 'blob', content: JSON.stringify(f, null, 2) });
        nextManagedPaths.add(fPath);
      }
      for (const ub of uploadedBlobs) {
        treeEntries.push({ path: ub.path, mode: '100644', type: 'blob', sha: ub.sha });
        nextManagedPaths.add(ub.path);
      }
      let extraAssets = 0;
      for (const m of mediaCache) {
        if (!m?.path || !m.path.startsWith('assets/') || !m.dataUrl) continue;
        nextManagedPaths.add(m.path);
        if (remotePaths.has(m.path) || uploadedBlobs.some((b) => b.path === m.path)) continue;
        const blobRes = await ghRequest('/git/blobs', cfg, {
          method: 'POST',
          body: JSON.stringify({ content: dataUrlToBase64(m.dataUrl), encoding: 'base64' })
        });
        treeEntries.push({ path: m.path, mode: '100644', type: 'blob', sha: blobRes.sha });
        extraAssets++;
      }

      // 3) Compute safe deletions ONLY for previously managed vault files or explicitly deleted pending ops
      const deleteCandidates = new Set();
      for (const oldP of prevManaged || []) {
        if (!nextManagedPaths.has(oldP) && remotePaths.has(oldP)) {
          deleteCandidates.add(oldP);
        }
      }
      for (const ch of pendingNotes) {
        if (ch.deleted && remotePaths.has(ch.path) && !nextManagedPaths.has(ch.path)) {
          deleteCandidates.add(ch.path);
        }
      }
      for (const op of pendingFriends) {
        const fPath = `.obsidian-rust/friends/${op.id}.json`;
        if (op.deleted && remotePaths.has(fPath) && !nextManagedPaths.has(fPath)) {
          deleteCandidates.add(fPath);
        }
      }
      for (const delP of deleteCandidates) {
        treeEntries.push({ path: delP, mode: '100644', type: 'blob', sha: null });
      }

      const newTree = await ghRequest('/git/trees', cfg, {
        method: 'POST',
        body: JSON.stringify({ base_tree: baseTreeSha, tree: treeEntries })
      });

      if (newTree.sha === baseTreeSha) {
        await window.ObsDB.clearPendingNotes();
        await window.ObsDB.clearPendingFriends();
        await window.ObsDB.setMeta('github_sync_paths', Array.from(nextManagedPaths));
        if (Array.isArray(data.canvases)) {
          await window.ObsCanvas?.importBoards?.(data.canvases);
        }
        await refreshPendingBadge();
        if (logEl) {
          logEl.textContent = `GitHub (${cfg.repo}@${cfg.branch}): изменений нет — всё уже синхронизировано.`;
          logEl.classList.remove('hidden');
        }
        window.ObsApp?.showToast('Изменений для отправки в GitHub нет');
        return;
      }

      const commitMsg = `Sync Tempo (${notes.length} notes, ${friends.length} friends${uploadedBlobs.length + extraAssets ? `, +${uploadedBlobs.length + extraAssets} media` : ''}${deleteCandidates.size ? `, -${deleteCandidates.size} del` : ''})`;
      const newCommit = await ghRequest('/git/commits', cfg, {
        method: 'POST',
        body: JSON.stringify({ message: commitMsg, tree: newTree.sha, parents: [parentSha] })
      });
      await ghRequest(`/git/refs/heads/${encodeURIComponent(cfg.branch)}`, cfg, {
        method: 'PATCH',
        body: JSON.stringify({ sha: newCommit.sha })
      });

      await window.ObsDB.clearPendingNotes();
      await window.ObsDB.clearPendingFriends();
      await window.ObsDB.setMeta('github_sync_paths', Array.from(nextManagedPaths));
      await refreshPendingBadge();

      if (logEl) {
        logEl.textContent = `Атомарный коммит в GitHub (${cfg.repo}@${cfg.branch}): ${newCommit.sha.slice(0, 7)} • заметок ${notes.length}, друзей ${friends.length}, медиа +${uploadedBlobs.length + extraAssets}, удалено ${deleteCandidates.size}.`;
        logEl.classList.remove('hidden');
      }
      window.ObsApp?.showToast(`GitHub синхронизирован (коммит ${newCommit.sha.slice(0, 7)})`);
    } catch (err) {
      if (logEl) {
        logEl.textContent = `Ошибка GitHub Push: ${err.message}`;
        logEl.classList.remove('hidden');
      }
    }
  }

  async function refreshTunnelStatus() {
    const box = document.getElementById('cf-status-box');
    const urlBox = document.getElementById('cf-url-box');
    const qrBox = document.getElementById('cf-qr-box');
    const btnStart = document.getElementById('btn-cf-start');
    const btnStop = document.getElementById('btn-cf-stop');
    const modeSel = document.getElementById('cf-share-mode');
    const pinInp = document.getElementById('cf-pin');
    if (!box) return;

    try {
      const st = await apiFetch('/api/tunnel/status');
      if (!st.cloudflared_available) {
        box.innerHTML = '<span class="muted">cloudflared не найден на ПК сервере.</span>';
        btnStart?.classList.add('hidden');
        btnStop?.classList.add('hidden');
        return;
      }
      if (modeSel && st.share_mode) modeSel.value = st.share_mode;
      if (pinInp && st.owner_pin && !pinInp.value) pinInp.value = st.owner_pin;

      if (st.running) {
        btnStart?.classList.add('hidden');
        btnStop?.classList.remove('hidden');
        if (st.public_url) {
          box.innerHTML = `<span class="status-badge free"><span class="status-dot"></span> Туннель активен</span> ${
            st.owner_pin ? `&nbsp;|&nbsp; PIN владельца: <code>${st.owner_pin}</code>` : ''
          }`;
          if (urlBox) {
            urlBox.innerHTML = `<a href="${st.public_url}" target="_blank" style="color:var(--accent);word-break:break-all;">${st.public_url}</a> <button type="button" class="btn small" id="btn-cf-copy">Копировать</button>`;
            urlBox.classList.remove('hidden');
          }
          if (qrBox && st.qr_svg) {
            qrBox.innerHTML = st.qr_svg;
            qrBox.classList.remove('hidden');
          }
        } else {
          box.innerHTML = '<span class="status-badge tentative">Запуск туннеля... Получаем URL...</span>';
          setTimeout(refreshTunnelStatus, 1500);
        }
      } else {
        btnStart?.classList.remove('hidden');
        btnStop?.classList.add('hidden');
        urlBox?.classList.add('hidden');
        qrBox?.classList.add('hidden');
        box.innerHTML = `<span class="muted">cloudflared готов. Туннель выключен.</span>${
          st.owner_pin ? ` PIN: <code>${st.owner_pin}</code>` : ''
        }`;
      }
    } catch {
      box.innerHTML = '<span class="muted">Управление туннелем доступно при работе с ПК-сервером.</span>';
    }
  }

  async function initSyncView() {
    const redirHint = document.getElementById('gd-redirect-hint');
    if (redirHint) {
      redirHint.textContent = window.location.origin + window.location.pathname;
    }
    document.getElementById('serverless-banner')?.classList.toggle('hidden', !serverlessMode);
    window.ObsGDrive?.renderDriveUi?.();

    if (!serverlessMode) {
      // Load server app info & QR
      try {
        const info = await apiFetch('/api/info');
        const qrBox = document.getElementById('qr-box');
        const urlsEl = document.getElementById('lan-urls-list');
        if (qrBox && info.qr_svg) qrBox.innerHTML = info.qr_svg;
        if (urlsEl && info.urls) {
          urlsEl.innerHTML = info.urls
            .map((u) => `<a href="${u}" target="_blank" style="color:var(--accent)">${u}</a>`)
            .join('');
        }
      } catch {
        const qrBox = document.getElementById('qr-box');
        if (qrBox) qrBox.innerHTML = '<span class="muted">Сервер ПК сейчас не запущен (оффлайн-режим).</span>';
      }

      await refreshTunnelStatus();
      await refreshGitStatus();
    }
    await refreshPendingBadge();

    const gh = loadGhConfig();
    const rEl = document.getElementById('gh-repo');
    const bEl = document.getElementById('gh-branch');
    const tEl = document.getElementById('gh-token');
    if (rEl) rEl.value = gh.repo;
    if (bEl) bEl.value = gh.branch;
    if (tEl) tEl.value = gh.token;

    const wf = loadWorkerConfig();
    const wfUrl = document.getElementById('wf-url');
    const wfKey = document.getElementById('wf-key');
    if (wfUrl) wfUrl.value = wf.url;
    if (wfKey) wfKey.value = wf.key;
  }

  // --- Optional Cloudflare Worker Companion Config ---
  function loadWorkerConfig() {
    return {
      url: (localStorage.getItem('obs_worker_url') || '').replace(/\/+$/, ''),
      key: localStorage.getItem('obs_worker_key') || ''
    };
  }

  function saveWorkerConfig(url, key) {
    localStorage.setItem('obs_worker_url', (url || '').trim().replace(/\/+$/, ''));
    localStorage.setItem('obs_worker_key', (key || '').trim());
  }

  async function workerFetch(path, options = {}) {
    const cfg = loadWorkerConfig();
    if (!cfg.url) throw new Error('Укажите URL Cloudflare Worker');
    const headers = { ...(options.headers || {}) };
    if (cfg.key) headers.Authorization = `Bearer ${cfg.key}`;
    const resp = await fetch(`${cfg.url}${path}`, { ...options, headers });
    const txt = await resp.text();
    if (!resp.ok) throw new Error(`Worker HTTP ${resp.status}: ${txt.slice(0, 140)}`);
    try { return JSON.parse(txt); } catch { return txt; }
  }

  async function refreshGitStatus() {
    const box = document.getElementById('git-status-box');
    if (!box) return;
    try {
      const st = await apiFetch('/api/git/status');
      if (!st.git_available) {
        box.innerHTML = '<span class="muted">Git не найден на ПК сервере.</span>';
        return;
      }
      if (!st.is_repo) {
        box.innerHTML = '<span class="muted">Папка Vault ещё не инициализирована как Git-репозиторий.</span>';
        return;
      }
      box.innerHTML = `
        <div><strong>Ветка:</strong> ${st.branch || '—'} &nbsp; | &nbsp; <strong>Remote:</strong> ${st.remote_url || 'не задан'}</div>
        <div><strong>Последний коммит:</strong> ${st.last_commit || 'нет'}</div>
        <div><strong>Изменённых файлов:</strong> ${st.changed_files.length} ${st.ahead || st.behind ? `(↑${st.ahead} ↓${st.behind})` : ''}</div>
      `;
    } catch {
      box.innerHTML = '<span class="muted">Статус Git доступен при подключении к серверу ПК.</span>';
    }
  }

  function bindEvents() {
    document.getElementById('btn-cf-start')?.addEventListener('click', async () => {
      const mode = document.getElementById('cf-share-mode')?.value || 'guest_calendar';
      const pin = document.getElementById('cf-pin')?.value || '';
      try {
        await apiFetch('/api/tunnel/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ share_mode: mode, pin: pin || null })
        });
        await refreshTunnelStatus();
        window.ObsApp?.showToast('Cloudflare Tunnel запущен');
      } catch (err) {
        window.ObsApp?.showToast(`Ошибка туннеля: ${err.message}`);
      }
    });

    document.getElementById('btn-cf-stop')?.addEventListener('click', async () => {
      try {
        await apiFetch('/api/tunnel/stop', { method: 'POST' });
        await refreshTunnelStatus();
        window.ObsApp?.showToast('Туннель остановлен');
      } catch (err) {
        window.ObsApp?.showToast(err.message);
      }
    });

    document.getElementById('btn-cf-save-access')?.addEventListener('click', async () => {
      const mode = document.getElementById('cf-share-mode')?.value || 'guest_calendar';
      const pin = document.getElementById('cf-pin')?.value || '';
      try {
        await apiFetch('/api/tunnel/access', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ share_mode: mode, pin: pin || null })
        });
        await refreshTunnelStatus();
        window.ObsApp?.showToast('Настройки доступа применены');
      } catch (err) {
        window.ObsApp?.showToast(err.message);
      }
    });

    document.getElementById('cf-url-box')?.addEventListener('click', (e) => {
      if (e.target.id === 'btn-cf-copy') {
        const a = document.querySelector('#cf-url-box a');
        if (a) {
          navigator.clipboard?.writeText(a.href);
          window.ObsApp?.showToast('Ссылка скопирована');
        }
      }
    });

    document.getElementById('btn-sync-now')?.addEventListener('click', async () => {
      if (serverlessMode) {
        await window.ObsGDrive?.syncNow({ quiet: false });
        return;
      }
      const ok = await syncWithServer();
      if (ok) await window.ObsApp?.reloadAll();
    });

    document.getElementById('btn-retry-pc-server')?.addEventListener('click', async () => {
      const isSrvless = await detectBackendMode();
      if (!isSrvless) {
        document.body.classList.remove('serverless-mode');
        document.getElementById('serverless-banner')?.classList.add('hidden');
        await window.ObsApp?.reloadAll();
        await initSyncView();
        window.ObsApp?.showToast('Подключён локальный сервер ПК');
      } else {
        window.ObsApp?.showToast('Локальный сервер недоступен — продолжаем в облачном режиме');
      }
    });

    document.getElementById('btn-install-pwa')?.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
    });

    document.getElementById('btn-git-init')?.addEventListener('click', async () => {
      const remote = document.getElementById('git-remote-input').value;
      const logEl = document.getElementById('git-log-box');
      try {
        const res = await apiFetch('/api/git/init', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ remote_url: remote || null })
        });
        logEl.textContent = res.log || 'Git инициализирован.';
        logEl.classList.remove('hidden');
        await refreshGitStatus();
      } catch (err) {
        logEl.textContent = err.message;
        logEl.classList.remove('hidden');
      }
    });

    document.getElementById('btn-git-sync')?.addEventListener('click', async () => {
      const message = document.getElementById('git-commit-msg').value;
      const logEl = document.getElementById('git-log-box');
      try {
        const res = await apiFetch('/api/git/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: message || null, pull: true, push: true })
        });
        logEl.textContent = res.log || 'Готово';
        logEl.classList.remove('hidden');
        await refreshGitStatus();
        await window.ObsApp?.reloadAll();
      } catch (err) {
        logEl.textContent = err.message;
        logEl.classList.remove('hidden');
      }
    });

    document.getElementById('btn-gh-save')?.addEventListener('click', () => {
      saveGhConfig(
        document.getElementById('gh-repo').value,
        document.getElementById('gh-branch').value,
        document.getElementById('gh-token').value
      );
      window.ObsApp?.showToast('Настройки GitHub сохранены в браузере');
    });
    document.getElementById('btn-gh-pull')?.addEventListener('click', pullFromGitHub);
    document.getElementById('btn-gh-push')?.addEventListener('click', pushToGitHub);

    document.getElementById('btn-wf-save')?.addEventListener('click', () => {
      saveWorkerConfig(
        document.getElementById('wf-url')?.value,
        document.getElementById('wf-key')?.value
      );
      window.ObsApp?.showToast('Настройки Cloudflare Worker сохранены');
    });
    document.getElementById('btn-wf-test')?.addEventListener('click', async () => {
      saveWorkerConfig(
        document.getElementById('wf-url')?.value,
        document.getElementById('wf-key')?.value
      );
      const logEl = document.getElementById('wf-log-box');
      try {
        const res = await workerFetch('/health');
        if (logEl) {
          logEl.textContent = `Worker доступен: ${JSON.stringify(res)}`;
          logEl.classList.remove('hidden');
        }
        window.ObsApp?.showToast('Cloudflare Worker отвечает');
      } catch (err) {
        if (logEl) {
          logEl.textContent = `Ошибка: ${err.message}`;
          logEl.classList.remove('hidden');
        }
      }
    });
    document.getElementById('btn-wf-push-guest')?.addEventListener('click', async () => {
      saveWorkerConfig(
        document.getElementById('wf-url')?.value,
        document.getElementById('wf-key')?.value
      );
      const logEl = document.getElementById('wf-log-box');
      try {
        const friends = await window.ObsDB.getAllFriends();
        const digestText = window.ObsCalendar?.buildDaySummaryText?.() || '';
        const res = await workerFetch('/calendar/snapshot', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ friends, digest_text: digestText })
        });
        if (logEl) {
          logEl.textContent = `Снимок опубликован (${res.count} профилей). Гостевой URL: ${loadWorkerConfig().url}/calendar/guest`;
          logEl.classList.remove('hidden');
        }
        window.ObsApp?.showToast('Гостевой календарь опубликован в Worker');
      } catch (err) {
        if (logEl) {
          logEl.textContent = `Ошибка публикации: ${err.message}`;
          logEl.classList.remove('hidden');
        }
      }
    });
    document.getElementById('btn-wf-send-digest')?.addEventListener('click', async () => {
      saveWorkerConfig(
        document.getElementById('wf-url')?.value,
        document.getElementById('wf-key')?.value
      );
      const logEl = document.getElementById('wf-log-box');
      try {
        const digestText = window.ObsCalendar?.buildDaySummaryText?.() || 'Tempo: проверка Telegram-дайджеста.';
        const res = await workerFetch('/telegram/digest', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: digestText })
        });
        if (logEl) {
          logEl.textContent = `Telegram-дайджест: ${JSON.stringify(res)}`;
          logEl.classList.remove('hidden');
        }
        window.ObsApp?.showToast('Дайджест отправлен в Telegram');
      } catch (err) {
        if (logEl) {
          logEl.textContent = `Ошибка Telegram: ${err.message}`;
          logEl.classList.remove('hidden');
        }
      }
    });

    document.getElementById('btn-export-bundle')?.addEventListener('click', async () => {
      const notes = await window.ObsDB.getAllNotes();
      const friends = await window.ObsDB.getAllFriends();
      const canvases = (await window.ObsCanvas?.getAllBoards?.()) || [];
      const payload = JSON.stringify({ exported_at: new Date().toISOString(), notes, friends, canvases }, null, 2);
      const blob = new Blob([payload], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `tempo-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
    });

    const buildZipBlob = (entries) => {
      const enc = new TextEncoder();
      const crcTable = new Uint32Array(256);
      for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        crcTable[i] = c >>> 0;
      }
      const crc32 = (u8) => {
        let c = 0xffffffff;
        for (let i = 0; i < u8.length; i++) c = crcTable[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
      };
      const localParts = [];
      const centralParts = [];
      let offset = 0;
      for (const e of entries) {
        const nameBytes = enc.encode(e.name.replace(/^\/+/, ''));
        const dataBytes = e.data instanceof Uint8Array ? e.data : enc.encode(String(e.data || ''));
        const crc = crc32(dataBytes);
        const lh = new DataView(new ArrayBuffer(30));
        lh.setUint32(0, 0x04034b50, true);
        lh.setUint16(4, 20, true);
        lh.setUint16(6, 0x0800, true); // UTF-8 flag
        lh.setUint16(8, 0, true); // STORE
        lh.setUint16(10, 0, true);
        lh.setUint16(12, 0x5521, true);
        lh.setUint32(14, crc, true);
        lh.setUint32(18, dataBytes.length, true);
        lh.setUint32(22, dataBytes.length, true);
        lh.setUint16(26, nameBytes.length, true);
        lh.setUint16(28, 0, true);
        localParts.push(new Uint8Array(lh.buffer), nameBytes, dataBytes);

        const ch = new DataView(new ArrayBuffer(46));
        ch.setUint32(0, 0x02014b50, true);
        ch.setUint16(4, 20, true);
        ch.setUint16(6, 20, true);
        ch.setUint16(8, 0x0800, true);
        ch.setUint16(10, 0, true);
        ch.setUint16(12, 0, true);
        ch.setUint16(14, 0x5521, true);
        ch.setUint32(16, crc, true);
        ch.setUint32(20, dataBytes.length, true);
        ch.setUint32(24, dataBytes.length, true);
        ch.setUint16(28, nameBytes.length, true);
        ch.setUint16(30, 0, true);
        ch.setUint16(32, 0, true);
        ch.setUint16(34, 0, true);
        ch.setUint16(36, 0, true);
        ch.setUint32(38, 0, true);
        ch.setUint32(42, offset, true);
        centralParts.push(new Uint8Array(ch.buffer), nameBytes);
        offset += 30 + nameBytes.length + dataBytes.length;
      }
      const cdSize = centralParts.reduce((s, p) => s + p.length, 0);
      const eocd = new DataView(new ArrayBuffer(22));
      eocd.setUint32(0, 0x06054b50, true);
      eocd.setUint16(4, 0, true);
      eocd.setUint16(6, 0, true);
      eocd.setUint16(8, entries.length, true);
      eocd.setUint16(10, entries.length, true);
      eocd.setUint32(12, cdSize, true);
      eocd.setUint32(16, offset, true);
      eocd.setUint16(20, 0, true);
      return new Blob([...localParts, ...centralParts, new Uint8Array(eocd.buffer)], { type: 'application/zip' });
    };

    document.getElementById('btn-export-zip')?.addEventListener('click', async () => {
      const notes = await window.ObsDB.getAllNotes();
      const friends = await window.ObsDB.getAllFriends();
      const entries = [];
      for (const n of notes) {
        const p = n?.meta?.path || n?.path;
        if (!p) continue;
        entries.push({ name: p, data: n.content || '' });
      }
      entries.push({ name: 'friends.json', data: JSON.stringify(friends || [], null, 2) });
      const canvases = (await window.ObsCanvas?.getAllBoards?.()) || [];
      for (const cv of canvases) {
        const safe = String(cv.name || cv.id || 'canvas').replace(/[\\/:*?"<>|]/g, '-');
        entries.push({ name: `Canvas/${safe}.canvas`, data: JSON.stringify(cv, null, 2) });
      }
      const blob = buildZipBlob(entries);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `tempo-vault-${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1500);
      window.ObsApp?.showToast?.(`Экспортировано ${notes.length} заметок в .zip`);
    });

    document.getElementById('import-bundle-input')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        if (Array.isArray(data.notes)) {
          for (const n of data.notes) {
            await window.ObsDB.putNote(n);
            await window.ObsDB.queueNoteChange({
              path: n.path,
              content: n.content,
              deleted: false,
              base_hash: null,
              client_updated_at: Date.now()
            });
          }
        }
        if (Array.isArray(data.friends)) {
          for (const f of data.friends) {
            await window.ObsDB.putFriend(f);
            await window.ObsDB.queueFriendOp({ id: f.id, friend: f, deleted: false });
          }
        }
        if (Array.isArray(data.canvases)) {
          await window.ObsCanvas?.importBoards?.(data.canvases);
        }
        await refreshPendingBadge();
        await window.ObsApp?.reloadFromCache();
        window.ObsApp?.showToast('Бэкап импортирован! Нажмите «Синхронизировать», если сервер включён.');
      } catch (err) {
        window.ObsApp?.showToast(`Ошибка импорта: ${err.message}`);
      }
      e.target.value = '';
    });
  }

  return {
    apiFetch,
    OfflineError,
    isOnline: () => online,
    isServerlessMode: () => serverlessMode,
    detectBackendMode,
    loadWorkerConfig,
    workerFetch,
    refreshConnectionPill,
    setOnlineState,
    refreshPendingBadge,
    syncWithServer,
    initSyncView,
    bindEvents
  };
})();
