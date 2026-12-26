window.ObsGDrive = (() => {
  const LS_CLIENT_ID = 'obs_gd_client_id';
  const LS_FOLDER = 'obs_gd_folder';
  const LS_AUTOSYNC = 'obs_gd_autosync';
  const LS_TOKEN = 'obs_gd_token';
  const LS_TOKEN_EXP = 'obs_gd_token_exp';
  const LS_USER = 'obs_gd_user';
  const LS_LAST_SYNC = 'obs_gd_last_sync';

  const SCOPE = 'https://www.googleapis.com/auth/drive.file';
  let syncInProgress = false;
  let autoSyncTimer = null;

  function loadConfig() {
    return {
      clientId: localStorage.getItem(LS_CLIENT_ID) || '',
      folder: localStorage.getItem(LS_FOLDER) || 'ObsidianRS',
      autoSync: localStorage.getItem(LS_AUTOSYNC) !== '0'
    };
  }

  function saveConfig(clientId, folder, autoSync = true) {
    localStorage.setItem(LS_CLIENT_ID, (clientId || '').trim());
    localStorage.setItem(LS_FOLDER, (folder || 'ObsidianRS').trim() || 'ObsidianRS');
    localStorage.setItem(LS_AUTOSYNC, autoSync ? '1' : '0');
  }

  function getToken() {
    const tok = localStorage.getItem(LS_TOKEN) || '';
    const exp = Number(localStorage.getItem(LS_TOKEN_EXP) || 0);
    if (!tok || Date.now() >= exp) return null;
    return tok;
  }

  function isAuthorized() {
    return Boolean(getToken());
  }

  function getUserLabel() {
    return localStorage.getItem(LS_USER) || '';
  }

  function getLastSync() {
    return Number(localStorage.getItem(LS_LAST_SYNC) || 0);
  }

  function fastHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  }

  function encodeSetupPayload(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decodeSetupPayload(b64u) {
    const pad = b64u.replace(/-/g, '+').replace(/_/g, '/');
    const padded = pad + '='.repeat((4 - (pad.length % 4)) % 4);
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  function buildSetupShareUrl() {
    const cfg = loadConfig();
    if (!cfg.clientId) return null;
    // Intentionally transfers ONLY public clientId & folder name — never OAuth tokens!
    const token = encodeSetupPayload({ clientId: cfg.clientId, folder: cfg.folder || 'ObsidianRS' });
    return `${window.location.origin}${window.location.pathname}#setup=${token}`;
  }

  function consumeRedirectCallback() {
    const rawHash = window.location.hash || '';
    if (rawHash.startsWith('#setup=')) {
      const encoded = rawHash.slice('#setup='.length).split('&')[0];
      const cleanUrl = window.location.origin + window.location.pathname + window.location.search;
      window.history.replaceState(null, '', cleanUrl);
      try {
        const data = decodeSetupPayload(encoded);
        const cid = typeof data?.clientId === 'string' ? data.clientId.trim() : '';
        const folder = typeof data?.folder === 'string' ? data.folder.trim() : 'ObsidianRS';
        if (cid && !/\s/.test(cid)) {
          saveConfig(cid, folder || 'ObsidianRS', true);
          return { handled: true, setupApplied: true };
        }
      } catch {}
      return { handled: true, error: 'Некорректная ссылка настроек' };
    }
    if (!rawHash || (!rawHash.includes('access_token=') && !rawHash.includes('error='))) {
      return { handled: false };
    }
    const params = new URLSearchParams(rawHash.replace(/^#/, ''));
    const state = params.get('state') || '';
    if (!state.startsWith('obsidian_gd_auth')) {
      return { handled: false };
    }

    const cleanUrl = window.location.origin + window.location.pathname + window.location.search;
    window.history.replaceState(null, '', cleanUrl);

    const err = params.get('error');
    if (err) {
      if (
        state === 'obsidian_gd_auth_silent' &&
        (err === 'interaction_required' || err === 'login_required' || err === 'consent_required')
      ) {
        return { handled: true, needsInteractiveSignIn: true };
      }
      return { handled: true, error: err };
    }

    const token = params.get('access_token');
    const expiresIn = Number(params.get('expires_in') || 3600);
    if (token) {
      localStorage.setItem(LS_TOKEN, token);
      localStorage.setItem(LS_TOKEN_EXP, String(Date.now() + Math.max(60, expiresIn - 90) * 1000));
      return { handled: true, authorized: true };
    }
    return { handled: false };
  }

  function signIn(forceAccountPicker = false, silent = false) {
    const cfg = loadConfig();
    if (!cfg.clientId) {
      window.ObsApp?.showToast('Сначала укажите Google OAuth Client ID в настройках Google Диска');
      return;
    }
    const redirectUri = window.location.origin + window.location.pathname;
    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', cfg.clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'token');
    authUrl.searchParams.set('scope', SCOPE);
    authUrl.searchParams.set('include_granted_scopes', 'true');
    authUrl.searchParams.set('state', silent ? 'obsidian_gd_auth_silent' : 'obsidian_gd_auth');
    if (silent) {
      authUrl.searchParams.set('prompt', 'none');
      const hint = getUserLabel();
      if (hint && hint.includes('@')) authUrl.searchParams.set('login_hint', hint);
    } else if (forceAccountPicker) {
      authUrl.searchParams.set('prompt', 'select_account');
    }
    if (window.Capacitor?.isNativePlatform?.()) {
      const browserPlugin = window.Capacitor.Plugins?.Browser;
      if (browserPlugin?.open) {
        browserPlugin.open({ url: authUrl.toString() });
      } else {
        window.open(authUrl.toString(), '_blank', 'noopener');
      }
      window.ObsApp?.showToast('Открыт внешний браузер (в Android APK для синка удобнее GitHub Sync)');
      return;
    }
    window.location.href = authUrl.toString();
  }

  function refreshSessionSilent() {
    signIn(false, true);
  }

  function getMinutesRemaining() {
    const exp = Number(localStorage.getItem(LS_TOKEN_EXP) || 0);
    if (!exp || Date.now() >= exp) return 0;
    return Math.max(1, Math.round((exp - Date.now()) / 60000));
  }

  function signOut() {
    const tok = localStorage.getItem(LS_TOKEN);
    localStorage.removeItem(LS_TOKEN);
    localStorage.removeItem(LS_TOKEN_EXP);
    localStorage.removeItem(LS_USER);
    if (tok) {
      fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(tok)}`, {
        method: 'POST'
      }).catch(() => {});
    }
    window.ObsSync?.refreshConnectionPill?.();
    renderDriveUi();
    window.ObsApp?.showToast('Вы вышли из Google Диска (локальный кэш сохранён)');
  }

  async function gdFetch(url, options = {}) {
    const tok = getToken();
    if (!tok) {
      throw new Error('Требуется вход в Google Диск');
    }
    const resp = await fetch(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${tok}`,
        ...(options.headers || {})
      }
    });
    if (resp.status === 401) {
      localStorage.removeItem(LS_TOKEN);
      localStorage.removeItem(LS_TOKEN_EXP);
      window.ObsSync?.refreshConnectionPill?.();
      renderDriveUi();
      throw new Error('Сессия Google Диска истекла — нажмите «Войти в Google Диск»');
    }
    if (!resp.ok) {
      const txt = await resp.text();
      throw new Error(`Google Drive ${resp.status}: ${txt.slice(0, 180)}`);
    }
    return resp;
  }

  async function fetchUserProfile() {
    try {
      const resp = await gdFetch('https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)');
      const data = await resp.json();
      const u = data.user;
      if (u) {
        const lbl = u.emailAddress || u.displayName || 'Google Drive';
        localStorage.setItem(LS_USER, lbl);
        return lbl;
      }
    } catch {}
    return getUserLabel();
  }

  async function ensureRootFolder(folderName) {
    const escaped = folderName.replace(/'/g, "\\'");
    const q = `name = '${escaped}' and mimeType = 'application/vnd.google-apps.folder' and 'root' in parents and trashed = false`;
    const listUrl = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=10`;
    const res = await (await gdFetch(listUrl)).json();
    if (res.files && res.files.length > 0) {
      return res.files[0].id;
    }

    const createResp = await gdFetch('https://www.googleapis.com/drive/v3/files?fields=id,name', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: folderName,
        mimeType: 'application/vnd.google-apps.folder',
        parents: ['root']
      })
    });
    const created = await createResp.json();
    return created.id;
  }

  async function listDriveTree(rootId) {
    const allFiles = [];
    let pageToken = '';
    do {
      const url = new URL('https://www.googleapis.com/drive/v3/files');
      url.searchParams.set('q', 'trashed = false');
      url.searchParams.set('pageSize', '1000');
      url.searchParams.set(
        'fields',
        'nextPageToken,files(id,name,mimeType,parents,modifiedTime,md5Checksum,appProperties,size)'
      );
      if (pageToken) url.searchParams.set('pageToken', pageToken);
      const data = await (await gdFetch(url.toString())).json();
      if (Array.isArray(data.files)) allFiles.push(...data.files);
      pageToken = data.nextPageToken || '';
    } while (pageToken);

    const byId = new Map(allFiles.map((f) => [f.id, f]));
    const resolveRelPath = (item) => {
      const parts = [item.name];
      let cur = item;
      for (let d = 0; d < 24; d++) {
        const pid = cur.parents?.[0];
        if (!pid) return null;
        if (pid === rootId) return parts.join('/');
        const parent = byId.get(pid);
        if (!parent) return null;
        parts.unshift(parent.name);
        cur = parent;
      }
      return null;
    };

    const folderIdByPath = new Map([['', rootId]]);
    const fileByPath = new Map();

    for (const item of allFiles) {
      if (item.id === rootId) continue;
      const rel = resolveRelPath(item);
      if (!rel) continue;
      if (item.mimeType === 'application/vnd.google-apps.folder') {
        folderIdByPath.set(rel, item.id);
      } else {
        fileByPath.set(rel, item);
      }
    }

    return { folderIdByPath, fileByPath };
  }

  async function ensureFolderPath(relDir, folderIdByPath, rootId) {
    if (!relDir) return rootId;
    if (folderIdByPath.has(relDir)) return folderIdByPath.get(relDir);

    const parts = relDir.split('/').filter(Boolean);
    let acc = '';
    let parentId = rootId;
    for (const seg of parts) {
      acc = acc ? `${acc}/${seg}` : seg;
      if (folderIdByPath.has(acc)) {
        parentId = folderIdByPath.get(acc);
        continue;
      }
      const resp = await gdFetch('https://www.googleapis.com/drive/v3/files?fields=id,name', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: seg,
          mimeType: 'application/vnd.google-apps.folder',
          parents: [parentId]
        })
      });
      const created = await resp.json();
      folderIdByPath.set(acc, created.id);
      parentId = created.id;
    }
    return parentId;
  }

  async function uploadDriveFile(existingId, name, parentId, mimeType, bodyBlob, appProperties = {}) {
    const boundary = 'obsidian_gd_' + Math.random().toString(36).slice(2, 12);
    const metadata = existingId
      ? { name, mimeType, appProperties }
      : { name, mimeType, parents: [parentId], appProperties };

    const head =
      `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${mimeType}\r\n\r\n`;
    const tail = `\r\n--${boundary}--`;
    const payload = new Blob([head, bodyBlob, tail], {
      type: `multipart/related; boundary=${boundary}`
    });

    const base = existingId
      ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingId)}`
      : 'https://www.googleapis.com/upload/drive/v3/files';
    const url = `${base}?uploadType=multipart&fields=id,name,md5Checksum,modifiedTime,appProperties,size`;

    const resp = await gdFetch(url, {
      method: existingId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body: payload
    });
    return resp.json();
  }

  async function trashDriveFile(fileId) {
    await gdFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true })
    });
  }

  async function downloadText(fileId) {
    const resp = await gdFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`);
    return resp.text();
  }

  async function downloadDataUrl(fileId) {
    const resp = await gdFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`);
    const blob = await resp.blob();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  async function syncNow({ quiet = false } = {}) {
    if (syncInProgress) return false;
    if (!isAuthorized()) {
      if (!quiet) window.ObsApp?.showToast('Сначала выполните вход в Google Диск');
      return false;
    }

    syncInProgress = true;
    const logEl = document.getElementById('gd-log-box');
    const logs = [];
    try {
      const cfg = loadConfig();
      if (!getUserLabel()) await fetchUserProfile();

      const rootId = await ensureRootFolder(cfg.folder);
      const { folderIdByPath, fileByPath } = await listDriveTree(rootId);
      const syncIndex = (await window.ObsDB.getMeta('gdrive_sync_index', {})) || {};

      // 1) Upload queued offline images / attachments to Drive/assets/
      const pendingAtts = await window.ObsDB.getPendingAttachments();
      const pathRemap = new Map();
      for (const att of pendingAtts) {
        const safeName = (att.filename || 'image.png').replace(/[^a-zA-Z0-9._-]/g, '_');
        const realPath = `assets/${Date.now()}_${safeName}`;
        const blob = await (await fetch(att.dataUrl)).blob();
        const parentId = await ensureFolderPath('assets', folderIdByPath, rootId);
        const uploaded = await uploadDriveFile(
          null,
          realPath.split('/').pop(),
          parentId,
          att.mimeType || 'image/png',
          blob,
          { obsPath: realPath }
        );
        await window.ObsDB.putMediaCache(realPath, att.dataUrl, uploaded.md5Checksum || null);
        if (att.placeholderPath) pathRemap.set(att.placeholderPath, realPath);
        fileByPath.set(realPath, uploaded);
        syncIndex[realPath] = { fileId: uploaded.id, md5Checksum: uploaded.md5Checksum, kind: 'asset' };
        await window.ObsDB.deletePendingAttachment(att.id, att.placeholderPath);
      }

      if (pathRemap.size > 0) {
        logs.push(`Вложений загружено в Диск: ${pathRemap.size}`);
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
        const allCached = await window.ObsDB.getAllNotes();
        for (const n of allCached) {
          let txt = n.content || '';
          for (const [oldP, newP] of pathRemap.entries()) txt = txt.split(oldP).join(newP);
          if (txt !== n.content) {
            n.content = txt;
            await window.ObsDB.putNote(n);
          }
        }
      }

      // 2) Push pending local note edits / deletions
      const pendingNotes = await window.ObsDB.getPendingNotes();
      let pushedNotes = 0;
      let conflicts = 0;
      for (const ch of pendingNotes) {
        const relPath = ch.path.replace(/\\/g, '/');
        const remote = fileByPath.get(relPath);

        if (ch.deleted) {
          if (remote) {
            await trashDriveFile(remote.id);
            fileByPath.delete(relPath);
          }
          delete syncIndex[relPath];
          pushedNotes++;
          continue;
        }

        const content = ch.content || '';
        const localIdx = syncIndex[relPath];
        if (remote && localIdx?.md5Checksum && remote.md5Checksum && remote.md5Checksum !== localIdx.md5Checksum) {
          // Preserve remote edits in a conflict copy so neither phone nor PC loses text
          const remoteRaw = await downloadText(remote.id);
          const decRemote = window.ObsCrypto?.decryptIfEncrypted
            ? await window.ObsCrypto.decryptIfEncrypted(remoteRaw)
            : { text: remoteRaw, locked: false };
          const remoteText = decRemote.text;
          if (decRemote.locked || remoteText !== content) {
            const stem = relPath.replace(/\.md$/i, '');
            const cPath = `${stem} (конфликт ${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}).md`;
            const cDir = cPath.includes('/') ? cPath.slice(0, cPath.lastIndexOf('/')) : '';
            const cParent = await ensureFolderPath(cDir, folderIdByPath, rootId);
            const cUploaded = await uploadDriveFile(
              null,
              cPath.split('/').pop(),
              cParent,
              'text/markdown; charset=utf-8',
              new Blob([remoteRaw], { type: 'text/markdown' }),
              { obsPath: cPath }
            );
            fileByPath.set(cPath, cUploaded);
            syncIndex[cPath] = {
              fileId: cUploaded.id,
              md5Checksum: cUploaded.md5Checksum,
              contentHash: fastHash(remoteText),
              kind: 'note'
            };
            const cDoc = {
              meta: { ...window.ObsMarkdown.extractLocalMeta(cPath, remoteText), hash: fastHash(remoteText) },
              content: remoteText,
              backlinks: [],
              outgoing_links: []
            };
            await window.ObsDB.putNote(cDoc);
            conflicts++;
          }
        }

        const dirPart = relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : '';
        const fileName = relPath.split('/').pop();
        const parentId = await ensureFolderPath(dirPart, folderIdByPath, rootId);
        const h = fastHash(content);
        const payloadText = window.ObsCrypto?.encryptIfEnabled
          ? await window.ObsCrypto.encryptIfEnabled(content)
          : content;
        const uploaded = await uploadDriveFile(
          remote?.id || null,
          fileName,
          parentId,
          'text/markdown; charset=utf-8',
          new Blob([payloadText], { type: 'text/markdown' }),
          { obsPath: relPath, obsHash: h }
        );
        fileByPath.set(relPath, uploaded);
        syncIndex[relPath] = {
          fileId: uploaded.id,
          md5Checksum: uploaded.md5Checksum,
          contentHash: h,
          kind: 'note'
        };
        const existingLocal = await window.ObsDB.getNote(relPath);
        if (existingLocal) {
          existingLocal.meta.hash = h;
          await window.ObsDB.putNote(existingLocal);
        }
        pushedNotes++;
      }
      if (pendingNotes.length > 0) {
        await window.ObsDB.clearPendingNotes();
        logs.push(`Заметки отправлены в Диск: ${pushedNotes}${conflicts ? ` (конфликт-копий: ${conflicts})` : ''}`);
      }

      // 3) Push pending friends changes
      const pendingFriends = await window.ObsDB.getPendingFriends();
      let pushedFriends = 0;
      for (const op of pendingFriends) {
        const relPath = `.obsidian-rust/friends/${op.id}.json`;
        const remote = fileByPath.get(relPath);
        if (op.deleted) {
          if (remote) {
            await trashDriveFile(remote.id);
            fileByPath.delete(relPath);
          }
          delete syncIndex[relPath];
        } else if (op.friend) {
          const parentId = await ensureFolderPath('.obsidian-rust/friends', folderIdByPath, rootId);
          const jsonStr = JSON.stringify(op.friend, null, 2);
          const uploaded = await uploadDriveFile(
            remote?.id || null,
            `${op.id}.json`,
            parentId,
            'application/json; charset=utf-8',
            new Blob([jsonStr], { type: 'application/json' }),
            { obsPath: relPath }
          );
          fileByPath.set(relPath, uploaded);
          syncIndex[relPath] = { fileId: uploaded.id, md5Checksum: uploaded.md5Checksum, kind: 'friend' };
        }
        pushedFriends++;
      }
      if (pendingFriends.length > 0) {
        await window.ObsDB.clearPendingFriends();
        logs.push(`Профили друзей обновлены в Диске: ${pushedFriends}`);
      }

      // 4) Pull changed/new files from Drive -> IndexedDB
      const [localNotes, localFriends, localMedia] = await Promise.all([
        window.ObsDB.getAllNotes(),
        window.ObsDB.getAllFriends(),
        window.ObsDB.getAllMediaCache()
      ]);
      const localNoteMap = new Map(localNotes.map((n) => [n.path, n]));
      const localFriendMap = new Map(localFriends.map((f) => [f.id, f]));
      const localMediaMap = new Map(localMedia.map((m) => [m.path, m]));

      let pulledNotes = 0;
      let pulledFriends = 0;
      let pulledAssets = 0;

      for (const [relPath, fMeta] of fileByPath.entries()) {
        if (relPath.startsWith('.obsidian-rust/friends/') && relPath.endsWith('.json')) {
          const fid = relPath.slice('.obsidian-rust/friends/'.length, -5);
          if (syncIndex[relPath]?.md5Checksum === fMeta.md5Checksum && localFriendMap.has(fid)) {
            continue;
          }
          const raw = await downloadText(fMeta.id);
          try {
            const friendObj = JSON.parse(raw);
            await window.ObsDB.putFriend(friendObj);
            syncIndex[relPath] = { fileId: fMeta.id, md5Checksum: fMeta.md5Checksum, kind: 'friend' };
            pulledFriends++;
          } catch {}
          continue;
        }

        if (relPath.startsWith('.obsidian-rust/')) continue;

        if (relPath.startsWith('assets/') && /\.(png|jpe?g|gif|webp|svg|webm|ogg|m4a|mp3|wav)$/i.test(relPath)) {
          const size = Number(fMeta.size || 0);
          const cached = localMediaMap.get(relPath);
          if (cached && cached.md5Checksum === fMeta.md5Checksum) continue;
          if (size <= 10 * 1024 * 1024) {
            const dataUrl = await downloadDataUrl(fMeta.id);
            await window.ObsDB.putMediaCache(relPath, dataUrl, fMeta.md5Checksum || null);
            syncIndex[relPath] = { fileId: fMeta.id, md5Checksum: fMeta.md5Checksum, kind: 'asset' };
            pulledAssets++;
          }
          continue;
        }

        if (relPath.toLowerCase().endsWith('.md')) {
          if (syncIndex[relPath]?.md5Checksum === fMeta.md5Checksum && localNoteMap.has(relPath)) {
            continue;
          }
          const rawRemote = await downloadText(fMeta.id);
          const dec = window.ObsCrypto?.decryptIfEncrypted
            ? await window.ObsCrypto.decryptIfEncrypted(rawRemote)
            : { text: rawRemote, locked: false };
          if (dec.locked) {
            logs.push(`🔒 Зашифровано (введите мастер-пароль E2EE): ${relPath}`);
            continue;
          }
          const content = dec.text;
          const h = fastHash(content);
          const meta = window.ObsMarkdown.extractLocalMeta(relPath, content);
          meta.hash = h;
          await window.ObsDB.putNote({ meta, content, backlinks: [], outgoing_links: [] });
          syncIndex[relPath] = {
            fileId: fMeta.id,
            md5Checksum: fMeta.md5Checksum,
            contentHash: h,
            kind: 'note'
          };
          pulledNotes++;
        }
      }

      // 5) Propagate remote deletions from another device
      let remoteDeleted = 0;
      for (const oldPath of Object.keys(syncIndex)) {
        if (!fileByPath.has(oldPath)) {
          if (oldPath.toLowerCase().endsWith('.md') && !oldPath.startsWith('.obsidian-rust/')) {
            await window.ObsDB.deleteNote(oldPath);
            remoteDeleted++;
          } else if (oldPath.startsWith('.obsidian-rust/friends/') && oldPath.endsWith('.json')) {
            const fid = oldPath.slice('.obsidian-rust/friends/'.length, -5);
            await window.ObsDB.deleteFriend(fid);
          }
          delete syncIndex[oldPath];
        }
      }

      // If remote is completely empty yet local already has notes/friends, push initial vault automatically!
      if (fileByPath.size === 0 && (localNotes.length > 0 || localFriends.length > 0)) {
        for (const n of localNotes) {
          await window.ObsDB.queueNoteChange({
            path: n.path,
            content: n.content,
            deleted: false,
            base_hash: null,
            client_updated_at: Date.now()
          });
        }
        for (const f of localFriends) {
          await window.ObsDB.queueFriendOp({ id: f.id, friend: f, deleted: false });
        }
        await window.ObsDB.setMeta('gdrive_sync_index', syncIndex);
        syncInProgress = false;
        return syncNow({ quiet });
      }

      await window.ObsDB.setMeta('gdrive_sync_index', syncIndex);
      localStorage.setItem(LS_LAST_SYNC, String(Date.now()));

      await window.ObsSync?.refreshPendingBadge?.();
      await window.ObsApp?.reloadFromCache?.(true);
      await window.ObsCalendar?.refreshData?.();
      window.ObsSync?.refreshConnectionPill?.();

      logs.push(
        `Синхронизация с Google Диском завершена: скачано заметок ${pulledNotes}, друзей ${pulledFriends}, медиа ${pulledAssets}, удалено ${remoteDeleted}.`
      );
      if (logEl) {
        logEl.textContent = logs.join('\n');
        logEl.classList.remove('hidden');
      }
      if (!quiet) window.ObsApp?.showToast('Синхронизация с Google Диском завершена');
      renderDriveUi();
      return true;
    } catch (err) {
      if (logEl) {
        logEl.textContent = `Ошибка Google Диска: ${err.message}`;
        logEl.classList.remove('hidden');
      }
      if (!quiet) window.ObsApp?.showToast(err.message);
      return false;
    } finally {
      syncInProgress = false;
    }
  }

  function scheduleAutoSync() {
    const cfg = loadConfig();
    if (!cfg.autoSync || !isAuthorized()) return;
    clearTimeout(autoSyncTimer);
    autoSyncTimer = setTimeout(() => {
      syncNow({ quiet: true });
    }, 3500);
  }

  function renderDriveUi() {
    const cfg = loadConfig();
    const stBox = document.getElementById('gd-status-box');
    const cInp = document.getElementById('gd-client-id');
    const fInp = document.getElementById('gd-folder');
    const autoCb = document.getElementById('gd-autosync');
    const btnIn = document.getElementById('btn-gd-signin');
    const btnOut = document.getElementById('btn-gd-signout');
    const btnSync = document.getElementById('btn-gd-sync');

    if (cInp && !cInp.value && cfg.clientId) cInp.value = cfg.clientId;
    if (fInp && !fInp.value) fInp.value = cfg.folder;
    if (autoCb) autoCb.checked = cfg.autoSync;

    const authed = isAuthorized();
    const btnRefresh = document.getElementById('btn-gd-refresh');
    btnIn?.classList.toggle('hidden', authed);
    btnOut?.classList.toggle('hidden', !authed);
    btnRefresh?.classList.toggle('hidden', !cfg.clientId || (!authed && !getUserLabel()));
    if (btnSync) btnSync.disabled = !authed;

    if (stBox) {
      if (!cfg.clientId) {
        stBox.innerHTML = '<span class="muted">Укажите Google OAuth Client ID ниже, чтобы подключить Google Диск.</span>';
      } else if (authed) {
        const last = getLastSync();
        const minsLeft = getMinutesRemaining();
        const lastStr = last ? ` • Синхр.: ${new Date(last).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}` : '';
        const expStr = minsLeft ? ` • сессия ~${minsLeft} мин` : '';
        stBox.innerHTML = `<span class="status-badge free"><span class="status-dot"></span> Подключён: ${window.ObsMarkdown?.escHtml(getUserLabel() || 'Google Диск')}</span><span class="muted">${lastStr}${expStr}</span>`;
      } else {
        stBox.innerHTML = '<span class="status-badge tentative">Требуется вход в Google Диск</span>';
      }
    }
  }

  function bindEvents() {
    document.getElementById('btn-gd-save')?.addEventListener('click', () => {
      saveConfig(
        document.getElementById('gd-client-id')?.value,
        document.getElementById('gd-folder')?.value,
        document.getElementById('gd-autosync')?.checked
      );
      renderDriveUi();
      window.ObsApp?.showToast('Настройки Google Диска сохранены');
    });

    document.getElementById('btn-gd-signin')?.addEventListener('click', () => {
      saveConfig(
        document.getElementById('gd-client-id')?.value,
        document.getElementById('gd-folder')?.value,
        document.getElementById('gd-autosync')?.checked
      );
      signIn(false);
    });

    document.getElementById('btn-gd-refresh')?.addEventListener('click', () => {
      saveConfig(
        document.getElementById('gd-client-id')?.value,
        document.getElementById('gd-folder')?.value,
        document.getElementById('gd-autosync')?.checked
      );
      refreshSessionSilent();
    });
    document.getElementById('btn-gd-signout')?.addEventListener('click', signOut);
    document.getElementById('btn-gd-sync')?.addEventListener('click', () => syncNow({ quiet: false }));
    document.getElementById('btn-gd-qr-setup')?.addEventListener('click', () => {
      saveConfig(
        document.getElementById('gd-client-id')?.value,
        document.getElementById('gd-folder')?.value,
        document.getElementById('gd-autosync')?.checked
      );
      const qrBox = document.getElementById('gd-setup-qr-box');
      if (!qrBox) return;
      const url = buildSetupShareUrl();
      if (!url) {
        window.ObsApp?.showToast('Сначала укажите Google OAuth Client ID');
        return;
      }
      if (!qrBox.classList.contains('hidden')) {
        qrBox.classList.add('hidden');
        return;
      }
      const svg = window.ObsQR?.toSvg?.(url, { pixelSize: 196, margin: 4 });
      if (!svg) {
        window.ObsApp?.showToast('Ссылка слишком длинная для QR — используйте кнопку копирования');
        return;
      }
      qrBox.innerHTML = `${svg}<div class="muted" style="font-size:11px;margin-top:6px;text-align:center;">Отсканируйте на телефоне — перенесёт только Client ID и папку (без токенов)</div>`;
      qrBox.classList.remove('hidden');
    });
    document.getElementById('btn-gd-copy-setup')?.addEventListener('click', async () => {
      saveConfig(
        document.getElementById('gd-client-id')?.value,
        document.getElementById('gd-folder')?.value,
        document.getElementById('gd-autosync')?.checked
      );
      const url = buildSetupShareUrl();
      if (!url) {
        window.ObsApp?.showToast('Сначала укажите Google OAuth Client ID');
        return;
      }
      try {
        await navigator.clipboard.writeText(url);
        window.ObsApp?.showToast('Ссылка переноса настроек скопирована (без токенов)');
      } catch {
        prompt('Скопируйте ссылку для открытия на телефоне:', url);
      }
    });
  }

  return {
    loadConfig,
    saveConfig,
    buildSetupShareUrl,
    consumeRedirectCallback,
    isAuthorized,
    getUserLabel,
    signIn,
    refreshSessionSilent,
    getMinutesRemaining,
    signOut,
    syncNow,
    scheduleAutoSync,
    renderDriveUi,
    bindEvents
  };
})();
