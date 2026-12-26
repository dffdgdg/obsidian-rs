window.ObsEditor = (() => {
  let currentDoc = null;
  let currentMode = 'notion';
  let lastEditMode = localStorage.getItem('obs_editor_last_edit_mode') || 'notion';
  let dirty = false;
  let autosaveTimer = null;
  let acItems = [];
  let acSelected = 0;
  let acTrigger = null;
  let speechRec = null;
  let speechActive = false;
  let recTimerId = null;
  let recStartMs = 0;
  let findMatches = [];
  let findIdx = -1;
  let findQuery = '';

  function setSavePill(state) {
    const el = document.getElementById('sb-save-state');
    if (!el) return;
    if (state === 'saving') {
      el.textContent = 'Сохранение...';
      el.classList.add('saving');
    } else if (state === 'offline') {
      el.textContent = 'Сохранено оффлайн';
      el.classList.remove('saving');
    } else {
      el.textContent = 'Сохранено';
      el.classList.remove('saving');
    }
  }

  function setMode(mode) {
    const prevMode = currentMode;
    currentMode = mode;
    const split = document.getElementById('editor-split');
    if (!split) return;

    const ta = document.getElementById('note-editor');
    if (prevMode === 'notion' && mode !== 'notion' && ta && currentDoc) {
      ta.value = window.ObsBlocks.getMarkdown();
    } else if (prevMode !== 'notion' && mode === 'notion' && ta && currentDoc) {
      window.ObsBlocks.loadMarkdown(ta.value, onBlocksChanged);
    }

    if (mode !== 'preview') {
      lastEditMode = mode;
      localStorage.setItem('obs_editor_last_edit_mode', mode);
    }
    split.classList.remove('mode-notion', 'mode-edit', 'mode-split', 'mode-preview');
    split.classList.add(`mode-${mode}`);
    document.querySelectorAll('.seg-btn[data-mode], .mobile-mode-pill[data-mob-mode], [data-mode-item]').forEach((b) => {
      const m = b.dataset.mode || b.dataset.mobMode || b.dataset.modeItem;
      b.classList.toggle('active', m === mode);
    });
    const modeToggleBtn = document.getElementById('btn-mode-toggle');
    if (modeToggleBtn) {
      const reading = mode === 'preview';
      modeToggleBtn.classList.toggle('is-reading', reading);
      modeToggleBtn.title = reading ? 'Вернуться к редактированию' : 'Режим чтения';
      modeToggleBtn.innerHTML = reading
        ? `${window.ObsIcons.svg('pencil', 14)}<span class="mode-toggle-lbl">Редактирование</span>`
        : `${window.ObsIcons.svg('bookOpen', 14)}<span class="mode-toggle-lbl">Чтение</span>`;
    }
    localStorage.setItem('obs_editor_mode', mode);

    if (mode === 'split' || mode === 'preview') {
      renderPreviewAndInspector();
    }
  }

  function onBlocksChanged(newMd) {
    const ta = document.getElementById('note-editor');
    if (ta) ta.value = newMd;
    renderPreviewAndInspector(false);
    scheduleAutosave();
  }

  function loadDocument(doc) {
    currentDoc = doc;
    dirty = false;
    setSavePill('saved');
    const emptyEl = document.getElementById('note-empty-state');
    const wsEl = document.getElementById('note-workspace');
    if (!doc) {
      emptyEl?.classList.remove('hidden');
      wsEl?.classList.add('hidden');
      return;
    }
    emptyEl?.classList.add('hidden');
    wsEl?.classList.remove('hidden');

    const titleInput = document.getElementById('note-title-input');
    const notionTitle = document.getElementById('notion-page-title');
    const notionCrumb = document.getElementById('notion-page-crumb');
    const crumb = document.getElementById('note-folder-crumb');
    const textarea = document.getElementById('note-editor');
    const mobTitle = document.getElementById('mobile-header-title');

    if (titleInput) titleInput.value = doc.meta.title;
    if (notionTitle) notionTitle.value = doc.meta.title;
    if (crumb) crumb.textContent = doc.meta.folder ? `${doc.meta.folder}/` : '';
    if (notionCrumb) notionCrumb.textContent = doc.meta.folder ? `Vault / ${doc.meta.folder}` : 'Vault';
    if (textarea) textarea.value = doc.content;
    if (mobTitle && (document.body.dataset.view || 'notes') === 'notes') {
      mobTitle.textContent = doc.meta.title;
    }

    window.ObsBlocks.loadMarkdown(doc.content, onBlocksChanged);
    renderPreviewAndInspector(true);
    loadNoteHistory(doc.meta.path);
  }

  async function loadNoteHistory(path) {
    const host = document.getElementById('note-history');
    if (!host) return;
    try {
      const res = await window.ObsSync.apiFetch(`/api/notes/history?path=${encodeURIComponent(path)}`);
      const versions = res.versions || [];
      if (versions.length === 0) {
        host.innerHTML = '<div class="muted">Предыдущих версий пока нет</div>';
        return;
      }
      host.innerHTML = versions
        .slice(0, 10)
        .map((v) => {
          const dt = new Date(v.created_at).toLocaleString('ru-RU', {
            day: '2-digit',
            month: '2-digit',
            hour: '2-digit',
            minute: '2-digit'
          });
          return `
            <div class="insp-item" style="display:flex;justify-content:space-between;align-items:center;gap:4px;">
              <div style="min-width:0;overflow:hidden;flex:1;">
                <div style="font-weight:600;">${dt}</div>
                <div class="muted" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${window.ObsMarkdown.escHtml(v.preview || `${v.size} Б`)}</div>
              </div>
              <button type="button" class="btn small" data-diff-ver="${v.id}" title="Сравнить изменения">Сравнить</button>
              <button type="button" class="btn small" data-restore-ver="${v.id}">Откат</button>
            </div>`;
        })
        .join('');
    } catch {
      host.innerHTML = '<div class="muted">История доступна при связи с сервером</div>';
    }
  }

  function buildExistingNotesSet() {
    const set = new Set();
    for (const n of window.ObsApp?.getNotesMetaList() || []) {
      set.add(n.path.replace(/\.md$/i, '').toLowerCase());
      set.add(n.title.toLowerCase());
      for (const a of n.aliases || []) set.add(a.toLowerCase());
    }
    return set;
  }

  function renderPreviewAndInspector(renderHtml = true) {
    if (!currentDoc) return;
    const textarea = document.getElementById('note-editor');
    const preview = document.getElementById('note-preview');
    const content = textarea ? textarea.value : currentDoc.content;
    const existingSet = buildExistingNotesSet();

    if (renderHtml && preview) {
      preview.innerHTML = window.ObsMarkdown.render(content, existingSet, {
        notesDocsMap: window.ObsApp?.getNotesDocsMap?.()
      });
    }

    const localMeta = window.ObsMarkdown.extractLocalMeta(currentDoc.meta.path, content);
    const statsEl = document.getElementById('note-stats');
    if (statsEl) {
      statsEl.innerHTML = `
        <div>Слов: <strong>${localMeta.word_count}</strong></div>
        <div>Задач: <strong>${localMeta.tasks_done}/${localMeta.tasks_total}</strong></div>
        <div>Теги: ${localMeta.tags.map((t) => `#${t}`).join(', ') || '—'}</div>
      `;
    }

    // Update bottom status bar
    const charCount = content.length;
    const readMin = Math.max(1, Math.ceil(localMeta.word_count / 180));
    const sbWords = document.getElementById('sb-words');
    const sbChars = document.getElementById('sb-chars');
    const sbRead = document.getElementById('sb-read-time');
    const sbTasks = document.getElementById('sb-tasks');
    if (sbWords) sbWords.textContent = `${localMeta.word_count} слов`;
    if (sbChars) sbChars.textContent = `${charCount} симв.`;
    if (sbRead) sbRead.textContent = `~${readMin} мин чтения`;
    if (sbTasks) {
      if (localMeta.tasks_total > 0) {
        const pct = Math.round((localMeta.tasks_done / localMeta.tasks_total) * 100);
        sbTasks.textContent = `Задачи: ${localMeta.tasks_done}/${localMeta.tasks_total} (${pct}%)`;
        sbTasks.classList.toggle('done', localMeta.tasks_done === localMeta.tasks_total);
      } else {
        sbTasks.textContent = '';
        sbTasks.classList.remove('done');
      }
    }

    const tocEl = document.getElementById('note-toc');
    if (tocEl) {
      if (localMeta.headings.length === 0) {
        tocEl.innerHTML = '<div class="muted">Нет заголовков</div>';
      } else {
        tocEl.innerHTML = localMeta.headings
          .map(
            (h) =>
              `<div class="insp-item" data-scroll-line="${h.line}" style="padding-left:${
                6 + (h.level - 1) * 10
              }px">${window.ObsMarkdown.escHtml(h.text)}</div>`
          )
          .join('');
      }
    }

    const blEl = document.getElementById('note-backlinks');
    const blCount = document.getElementById('backlinks-count');
    const backlinks = currentDoc.backlinks || [];
    if (blCount) blCount.textContent = String(backlinks.length);
    const sbBl = document.getElementById('sb-backlinks');
    if (sbBl) sbBl.textContent = `Обратных ссылок: ${backlinks.length}`;
    if (blEl) {
      blEl.innerHTML =
        backlinks.length === 0
          ? '<div class="muted">Нет обратных ссылок</div>'
          : backlinks
              .map(
                (b) =>
                  `<div class="insp-item" data-open-path="${window.ObsMarkdown.escHtml(b.source_path)}"><strong>${window.ObsMarkdown.escHtml(b.source_title)}</strong><div class="muted">${window.ObsMarkdown.escHtml(b.snippet)}</div></div>`
              )
              .join('');
    }

    const olEl = document.getElementById('note-outlinks');
    const olCount = document.getElementById('outlinks-count');
    const outlinks = localMeta.links;
    if (olCount) olCount.textContent = String(outlinks.length);
    if (olEl) {
      olEl.innerHTML =
        outlinks.length === 0
          ? '<div class="muted">Нет ссылок</div>'
          : outlinks
              .map(
                (l) =>
                  `<div class="insp-item" data-open-wikilink="${window.ObsMarkdown.escHtml(l)}">[[${window.ObsMarkdown.escHtml(l)}]]</div>`
              )
              .join('');
    }

    const notesMeta = window.ObsApp?.getNotesMetaList() || [];
    const liveOutgoing = outlinks.map((l) => {
      const key = l.replace(/\\/g, '/').replace(/\.md$/i, '').toLowerCase();
      const found = notesMeta.find(
        (m) =>
          m.path.replace(/\.md$/i, '').toLowerCase() === key ||
          m.title.toLowerCase() === key
      );
      return { target: l, resolved_path: found?.path || null, exists: Boolean(found) };
    });
    window.ObsGraph?.renderLocalGraph('local-graph-canvas', {
      meta: { ...currentDoc.meta, tags: localMeta.tags },
      backlinks,
      outgoing_links: liveOutgoing
    });
  }

  async function saveCurrent(silent = false) {
    if (!currentDoc) return;
    const textarea = document.getElementById('note-editor');
    const content =
      currentMode === 'notion'
        ? window.ObsBlocks.getMarkdown()
        : textarea
        ? textarea.value
        : currentDoc.content;
    if (textarea && textarea.value !== content) textarea.value = content;

    const path = currentDoc.meta.path;
    const baseHash = currentDoc.meta.hash;

    try {
      const saved = await window.ObsSync.apiFetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, content, base_hash: baseHash })
      });
      currentDoc = saved;
      dirty = false;
      setSavePill('saved');
      await window.ObsDB.putNote(saved);
      window.ObsApp?.indexDoc?.(saved);
      await window.ObsApp?.refreshMetadataOnly();
      renderPreviewAndInspector(currentMode === 'split' || currentMode === 'preview');
      if (!silent) window.ObsApp?.showToast('Сохранено');
    } catch (err) {
      if (err.isOffline) {
        const localMeta = window.ObsMarkdown.extractLocalMeta(path, content);
        localMeta.hash = baseHash;
        currentDoc = { ...currentDoc, meta: localMeta, content };
        dirty = false;
        setSavePill('offline');
        await window.ObsDB.putNote(currentDoc);
        await window.ObsDB.queueNoteChange({
          path,
          content,
          deleted: false,
          base_hash: baseHash,
          client_updated_at: Date.now()
        });
        await window.ObsSync.refreshPendingBadge();
        await window.ObsApp?.reloadFromCache(false, { skipActiveReload: true });
        window.ObsGDrive?.scheduleAutoSync?.();
        if (!silent) window.ObsApp?.showToast('Сохранено локально');
      } else {
        window.ObsApp?.showToast(`Ошибка сохранения: ${err.message}`);
      }
    }
  }

  function scheduleAutosave() {
    dirty = true;
    setSavePill('saving');
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(() => {
      if (dirty) saveCurrent(true);
    }, 800);
  }

  function getActiveTextarea() {
    const active = document.activeElement;
    if (active && active.tagName === 'TEXTAREA' && (active.dataset.blkTa || active.id === 'note-editor')) {
      return active;
    }
    return document.getElementById('note-editor');
  }

  function wrapSelection(wrapStr) {
    const ta = getActiveTextarea();
    if (!ta) return;
    if (currentMode === 'notion' && ta.id === 'note-editor') {
      window.ObsApp?.showToast('Нажмите на блок текста, чтобы отформатировать');
      return;
    }
    if (window.ObsBlocks?.applyToggleWrapOnTextarea) {
      window.ObsBlocks.applyToggleWrapOnTextarea(ta, wrapStr);
    } else {
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const sel = ta.value.slice(start, end);
      ta.setRangeText(`${wrapStr}${sel}${wrapStr}`, start, end, 'end');
    }
    ta.focus();
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function prefixLine(prefix) {
    const ta = getActiveTextarea();
    if (!ta) return;
    const pos = ta.selectionStart;
    const lineStart = ta.value.lastIndexOf('\n', pos - 1) + 1;
    ta.setRangeText(prefix, lineStart, lineStart, 'end');
    ta.focus();
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function insertTextAtCursor(text) {
    const ta = getActiveTextarea();
    if (!ta) return;
    const pos = ta.selectionStart;
    ta.setRangeText(text, pos, ta.selectionEnd, 'end');
    ta.focus();
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function checkAutocomplete() {
    const ta = document.getElementById('note-editor');
    const popup = document.getElementById('autocomplete-popup');
    if (!ta || !popup) return;
    const pos = ta.selectionStart;
    const before = ta.value.slice(0, pos);

    const linkMatch = before.match(/\[\[([^\[\]\n]*)$/);
    if (linkMatch) {
      const q = linkMatch[1].toLowerCase();
      const notes = window.ObsApp?.getNotesMetaList() || [];
      acItems = notes
        .filter((n) => n.title.toLowerCase().includes(q) || n.path.toLowerCase().includes(q))
        .slice(0, 10)
        .map((n) => ({ label: n.title, sub: n.folder || '/', insert: `${n.title}]]` }));
      acTrigger = { type: 'link', startIdx: pos - linkMatch[1].length };
      renderAcPopup(popup);
      return;
    }

    const tagMatch = before.match(/(?:^|\s)#([A-Za-zА-Яа-яЁё0-9_/\-]*)$/);
    if (tagMatch) {
      const q = tagMatch[1].toLowerCase();
      const tags = window.ObsApp?.getAllTags() || [];
      acItems = tags
        .filter((t) => t.tag.toLowerCase().includes(q))
        .slice(0, 10)
        .map((t) => ({ label: `#${t.tag}`, sub: `${t.count}`, insert: `${t.tag} ` }));
      acTrigger = { type: 'tag', startIdx: pos - tagMatch[1].length };
      renderAcPopup(popup);
      return;
    }

    hideAutocomplete();
  }

  function renderAcPopup(popup) {
    if (acItems.length === 0) {
      hideAutocomplete();
      return;
    }
    acSelected = 0;
    popup.innerHTML = acItems
      .map(
        (it, idx) =>
          `<div class="ac-item ${idx === 0 ? 'selected' : ''}" data-ac-idx="${idx}"><span>${it.label}</span><span class="muted">${it.sub}</span></div>`
      )
      .join('');
    popup.classList.remove('hidden');
  }

  function hideAutocomplete() {
    acItems = [];
    acTrigger = null;
    document.getElementById('autocomplete-popup')?.classList.add('hidden');
  }

  function applyAutocomplete(idx) {
    const ta = document.getElementById('note-editor');
    const item = acItems[idx];
    if (!ta || !item || !acTrigger) return;
    ta.setRangeText(item.insert, acTrigger.startIdx, ta.selectionStart, 'end');
    hideAutocomplete();
    renderPreviewAndInspector(true);
    scheduleAutosave();
    ta.focus();
  }

  function computeLineDiff(oldText, newText) {
    const a = (oldText || '').replace(/\r\n/g, '\n').split('\n');
    const b = (newText || '').replace(/\r\n/g, '\n').split('\n');
    if (a.length > 500 || b.length > 500) {
      return [
        ...a.map((l) => ({ type: 'del', text: l })),
        ...b.map((l) => ({ type: 'add', text: l }))
      ];
    }
    const m = a.length;
    const n = b.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const ops = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        ops.push({ type: 'eq', text: a[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: 'del', text: a[i] });
        i++;
      } else {
        ops.push({ type: 'add', text: b[j] });
        j++;
      }
    }
    while (i < m) ops.push({ type: 'del', text: a[i++] });
    while (j < n) ops.push({ type: 'add', text: b[j++] });
    return ops;
  }

  function insertImageMarkdownPath(imgPath, altName) {
    if (currentMode === 'notion') {
      const md = `${window.ObsBlocks.getMarkdown().trimEnd()}\n\n![${altName || 'image'}](${imgPath})\n`;
      window.ObsBlocks.loadMarkdown(md, onBlocksChanged);
      onBlocksChanged(md);
    } else {
      insertTextAtCursor(`\n![${altName || 'image'}](${imgPath})\n`);
    }
  }

  function setVoiceUi(active, interimText = '') {
    const btn = document.getElementById('btn-record-voice');
    const pill = document.getElementById('voice-rec-pill');
    const mobPill = document.getElementById('mobile-voice-rec-pill');
    const bar = document.getElementById('voice-live-bar');
    const prevEl = document.getElementById('voice-live-preview');
    if (btn) {
      btn.classList.toggle('recording', active);
      btn.innerHTML = active
        ? `${window.ObsIcons.svg('square', 13)} Остановить диктовку`
        : `${window.ObsIcons.svg('mic', 14)} Голосовой ввод`;
    }
    pill?.classList.toggle('hidden', !active);
    mobPill?.classList.toggle('hidden', !active);
    bar?.classList.toggle('hidden', !active);
    if (prevEl) prevEl.textContent = interimText || 'Говорите — текст появится прямо в заметке…';
  }

  function stopVoiceDictation() {
    speechActive = false;
    clearInterval(recTimerId);
    recTimerId = null;
    try { speechRec?.stop?.(); } catch {}
    speechRec = null;
    setVoiceUi(false);
    const timerEl = document.getElementById('voice-rec-timer');
    const mobTimerEl = document.getElementById('mobile-voice-rec-timer');
    if (timerEl) timerEl.textContent = '0:00';
    if (mobTimerEl) mobTimerEl.textContent = '0:00';
  }

  async function toggleVoiceRecording() {
    if (speechActive && speechRec) {
      stopVoiceDictation();
      return;
    }

    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      window.ObsApp?.showToast('Голосовой ввод не поддерживается в этом окне (нужен Chrome, Edge или WebView с распознаванием речи)');
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.lang = 'ru-RU';
      rec.continuous = true;
      rec.interimResults = true;
      speechRec = rec;
      speechActive = true;
      recStartMs = Date.now();
      setVoiceUi(true, '');

      rec.onresult = (event) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          const text = res[0]?.transcript || '';
          if (res.isFinal) {
            if (currentMode === 'notion') {
              window.ObsBlocks?.appendOrInsertText?.(text);
            } else {
              const ta = document.getElementById('note-editor');
              if (ta) {
                const s = ta.selectionStart;
                const sep = s > 0 && !/\s$/.test(ta.value.slice(0, s)) ? ' ' : '';
                insertTextAtCursor(`${sep}${text.trim()} `);
              }
            }
          } else {
            interim += text;
          }
        }
        const prevEl = document.getElementById('voice-live-preview');
        if (prevEl) prevEl.textContent = interim.trim() || 'Слушаю…';
      };

      rec.onerror = (ev) => {
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          window.ObsApp?.showToast('Нет доступа к микрофону для голосового ввода');
          stopVoiceDictation();
        } else if (ev.error !== 'no-speech' && ev.error !== 'aborted') {
          window.ObsApp?.showToast(`Ошибка голосового ввода: ${ev.error}`);
        }
      };

      rec.onend = () => {
        if (speechActive) {
          try { rec.start(); } catch { stopVoiceDictation(); }
        }
      };

      rec.start();
      const timerEl = document.getElementById('voice-rec-timer');
      const mobTimerEl = document.getElementById('mobile-voice-rec-timer');
      if (timerEl) timerEl.textContent = '0:00';
      if (mobTimerEl) mobTimerEl.textContent = '0:00';
      recTimerId = setInterval(() => {
        const s = Math.floor((Date.now() - recStartMs) / 1000);
        const label = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
        if (timerEl) timerEl.textContent = label;
        if (mobTimerEl) mobTimerEl.textContent = label;
      }, 500);
    } catch (err) {
      stopVoiceDictation();
      window.ObsApp?.showToast(`Не удалось запустить голосовой ввод: ${err.message || err.name}`);
    }
  }

  // --- In-Note Find (Ctrl+F) ---
  function clearFindHighlights() {
    document.querySelectorAll('mark.note-find-hit').forEach((m) => {
      const parent = m.parentNode;
      if (!parent) return;
      parent.replaceChild(document.createTextNode(m.textContent || ''), m);
      parent.normalize();
    });
    findMatches = [];
    findIdx = -1;
  }

  function updateFindCounter() {
    const cnt = document.getElementById('note-find-count');
    if (!cnt) return;
    if (!findQuery) cnt.textContent = '';
    else if (findMatches.length === 0) cnt.textContent = '0 / 0';
    else cnt.textContent = `${findIdx + 1} / ${findMatches.length}`;
  }

  function jumpFind(delta = 1) {
    if (findMatches.length === 0) return;
    findIdx = (findIdx + delta + findMatches.length) % findMatches.length;
    if (currentMode === 'edit' || currentMode === 'split') {
      const ta = document.getElementById('note-editor');
      const hit = findMatches[findIdx];
      if (ta && hit) {
        ta.focus();
        ta.setSelectionRange(hit.start, hit.end);
        const approxLine = ta.value.slice(0, hit.start).split('\n').length;
        ta.scrollTop = Math.max(0, (approxLine - 4) * 21);
      }
    } else {
      findMatches.forEach((m, i) => m.classList.toggle('active', i === findIdx));
      findMatches[findIdx]?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    }
    updateFindCounter();
  }

  function runFind(q) {
    clearFindHighlights();
    findQuery = String(q || '');
    const needle = findQuery.toLowerCase();
    if (!needle) {
      updateFindCounter();
      return;
    }
    if (currentMode === 'edit' || currentMode === 'split') {
      const ta = document.getElementById('note-editor');
      if (!ta) return;
      const hay = ta.value.toLowerCase();
      let pos = 0;
      while ((pos = hay.indexOf(needle, pos)) !== -1) {
        findMatches.push({ start: pos, end: pos + needle.length });
        pos += needle.length;
      }
      if (findMatches.length > 0) jumpFind(1);
      else updateFindCounter();
      return;
    }
    const root = currentMode === 'preview'
      ? document.getElementById('note-preview')
      : document.getElementById('notion-blocks-list');
    if (!root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.parentElement) return NodeFilter.FILTER_REJECT;
        if (node.parentElement.closest('script,style,mark.note-find-hit,.lp-mark')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const tn of nodes) {
      const text = tn.nodeValue;
      const lower = text.toLowerCase();
      if (!lower.includes(needle)) continue;
      const frag = document.createDocumentFragment();
      let last = 0;
      let idx;
      while ((idx = lower.indexOf(needle, last)) !== -1) {
        if (idx > last) frag.appendChild(document.createTextNode(text.slice(last, idx)));
        const mark = document.createElement('mark');
        mark.className = 'note-find-hit';
        mark.textContent = text.slice(idx, idx + needle.length);
        frag.appendChild(mark);
        findMatches.push(mark);
        last = idx + needle.length;
      }
      if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
      tn.parentNode.replaceChild(frag, tn);
    }
    if (findMatches.length > 0) jumpFind(1);
    else updateFindCounter();
  }

  function openFindBar() {
    const bar = document.getElementById('note-find-bar');
    const inp = document.getElementById('note-find-input');
    if (!bar || !inp) return;
    bar.classList.remove('hidden');
    inp.focus();
    inp.select();
    if (inp.value) runFind(inp.value);
  }

  function closeFindBar() {
    document.getElementById('note-find-bar')?.classList.add('hidden');
    clearFindHighlights();
    findQuery = '';
    updateFindCounter();
  }

  async function uploadMediaFile(file, customAlt = null) {
    if (!file) return;
    const isAudio = (file.type || '').startsWith('audio/') || /\.(webm|ogg|m4a|mp3|wav)$/i.test(file.name || '');
    const alt = customAlt || file.name || (isAudio ? 'Голосовая заметка' : 'image');
    const form = new FormData();
    form.append('file', file, file.name || (isAudio ? 'voice.webm' : 'image.png'));
    try {
      const res = await window.ObsSync.apiFetch('/api/attachments', {
        method: 'POST',
        body: form
      });
      insertImageMarkdownPath(res.path, alt);
      window.ObsApp?.showToast(isAudio ? 'Голосовая заметка добавлена' : 'Изображение добавлено');
    } catch (err) {
      if (err.isOffline || !navigator.onLine) {
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        const safeName = (file.name || (isAudio ? 'voice.webm' : 'image.png')).replace(/[^a-zA-Z0-9._-]/g, '_');
        const id = `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const placeholderPath = `assets/offline_${Date.now()}_${safeName}`;
        await window.ObsDB.queueAttachment({
          id,
          placeholderPath,
          filename: safeName,
          mimeType: file.type || (isAudio ? 'audio/webm' : 'image/png'),
          dataUrl,
          createdAt: Date.now()
        });
        await window.ObsSync.refreshPendingBadge();
        insertImageMarkdownPath(placeholderPath, alt);
        window.ObsGDrive?.scheduleAutoSync?.();
        window.ObsApp?.showToast(
          isAudio
            ? 'Голосовая заметка сохранена локально (оффлайн/Диск)'
            : 'Изображение сохранено локально (оффлайн/Диск)'
        );
      } else {
        window.ObsApp?.showToast(`Ошибка загрузки: ${err.message}`);
      }
    }
  }

  async function uploadImageFile(file) {
    return uploadMediaFile(file, null);
  }

  function setupMobileKeyboardBar() {
    const bar = document.getElementById('mobile-kb-bar');
    const sub = document.getElementById('mobile-kb-submenu');
    if (!bar || !sub) return;
    let activeGroup = null;
    let autoStyleOpen = false;

    const GROUPS = {
      style: [
        { act: 'bold', html: window.ObsIcons.svg('bold', 15), title: 'Жирный' },
        { act: 'italic', html: window.ObsIcons.svg('italic', 15), title: 'Курсив' },
        { act: 'strike', html: window.ObsIcons.svg('strikethrough', 15), title: 'Зачёркнутый' },
        { act: 'code', html: window.ObsIcons.svg('code', 15), title: 'Код' }
      ],
      struct: [
        { act: 'h1', html: 'H1', title: 'Заголовок 1' },
        { act: 'h2', html: 'H2', title: 'Заголовок 2' },
        { act: 'h3', html: 'H3', title: 'Заголовок 3' },
        { act: 'bullet', html: window.ObsIcons.svg('list', 15), title: 'Маркированный список' },
        { act: 'numbered', html: window.ObsIcons.svg('listOrdered', 15), title: 'Нумерованный список' },
        { act: 'quote', html: window.ObsIcons.svg('quote', 14), title: 'Цитата' },
        { act: 'indent', html: '⇥', title: 'Отступ вправо' },
        { act: 'outdent', html: '⇤', title: 'Отступ влево' }
      ]
    };

    const closeSubmenu = () => {
      activeGroup = null;
      autoStyleOpen = false;
      sub.classList.add('hidden');
      bar.querySelectorAll('[data-mkb-group]').forEach((b) => b.classList.remove('active'));
    };

    const openSubmenu = (groupName, isAuto = false) => {
      const items = GROUPS[groupName];
      if (!items) return;
      activeGroup = groupName;
      autoStyleOpen = isAuto;
      sub.innerHTML = items
        .map(
          (it) =>
            `<button type="button" class="mkb-btn mkb-sub-btn" data-mkb="${it.act}" title="${it.title}">${it.html}</button>`
        )
        .join('');
      sub.classList.remove('hidden');
      bar.querySelectorAll('[data-mkb-group]').forEach((b) => {
        b.classList.toggle('active', b.dataset.mkbGroup === groupName);
      });
    };

    const updateViewportVars = () => {
      const vv = window.visualViewport;
      if (!vv) {
        document.documentElement.style.setProperty('--kb-offset', '0px');
        document.documentElement.style.setProperty('--vv-height', `${window.innerHeight}px`);
        return;
      }
      const kbOffset = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)));
      document.documentElement.style.setProperty('--kb-offset', `${kbOffset}px`);
      document.documentElement.style.setProperty('--vv-height', `${Math.round(vv.height)}px`);
      document.body.classList.toggle('mobile-kb-visible', kbOffset > 80);
    };

    const syncBarVisibility = () => {
      updateViewportVars();
      const isMob = window.innerWidth <= 860;
      const inNotes = document.getElementById('view-notes')?.classList.contains('active');
      const ae = document.activeElement;
      const inEditor =
        Boolean(ae && (ae.id === 'note-editor' || ae.dataset?.blkTa)) ||
        Boolean(window.ObsBlocks?.isMenuOpen?.());
      const show = isMob && inNotes && inEditor;
      bar.classList.toggle('hidden', !show);
      document.body.classList.toggle('mobile-bar-open', show);
      if (!show) closeSubmenu();
      document.body.classList.toggle('mkb-sub-open', show && Boolean(activeGroup));
    };

    // Context-aware: auto-show Style submenu when text is selected on mobile
    document.addEventListener('selectionchange', () => {
      if (window.innerWidth > 860 || bar.classList.contains('hidden')) return;
      if (window.ObsBlocks?.isMenuOpen?.()) return;
      const ae = document.activeElement;
      if (!ae || ae.tagName !== 'TEXTAREA' || !(ae.id === 'note-editor' || ae.dataset?.blkTa)) return;
      const hasSel = ae.selectionEnd > ae.selectionStart;
      if (hasSel && !activeGroup) {
        openSubmenu('style', true);
        document.body.classList.add('mkb-sub-open');
      } else if (!hasSel && autoStyleOpen) {
        closeSubmenu();
        document.body.classList.remove('mkb-sub-open');
      }
    });

    window.visualViewport?.addEventListener('resize', syncBarVisibility);
    window.visualViewport?.addEventListener('scroll', updateViewportVars);
    window.addEventListener('resize', syncBarVisibility);
    document.addEventListener('focusin', () => setTimeout(syncBarVisibility, 40));
    document.addEventListener('focusout', () => setTimeout(syncBarVisibility, 180));

    const runAction = (act, anchorBtn) => {
      if (act === 'hidekb') {
        closeSubmenu();
        window.ObsBlocks?.closeSlashMenu?.();
        document.activeElement?.blur?.();
        bar.classList.add('hidden');
        document.body.classList.remove('mkb-sub-open');
        return;
      }

      if (currentMode === 'notion') {
        if (act === 'slash') {
          closeSubmenu();
          document.body.classList.remove('mkb-sub-open');
          window.ObsBlocks.toggleSlashFromToolbar(anchorBtn);
        } else if (['h1', 'h2', 'h3', 'todo', 'bullet', 'numbered', 'quote'].includes(act)) {
          window.ObsBlocks.transformActiveBlock(act);
        } else if (act === 'bold') window.ObsBlocks.wrapActiveBlockSelection('**');
        else if (act === 'italic') window.ObsBlocks.wrapActiveBlockSelection('*');
        else if (act === 'strike') window.ObsBlocks.wrapActiveBlockSelection('~~');
        else if (act === 'code') window.ObsBlocks.wrapActiveBlockSelection('`');
        else if (act === 'wikilink') window.ObsBlocks.insertIntoActiveBlock('[[');
        else if (act === 'tag') window.ObsBlocks.insertIntoActiveBlock('#');
        else if (act === 'indent') window.ObsBlocks.indentActiveBlock(1);
        else if (act === 'outdent') window.ObsBlocks.indentActiveBlock(-1);
      } else {
        if (act === 'slash') {
          closeSubmenu();
          document.body.classList.remove('mkb-sub-open');
          setMode('notion');
          window.ObsBlocks.toggleSlashFromToolbar(anchorBtn);
        } else if (act === 'h1') prefixLine('# ');
        else if (act === 'h2') prefixLine('## ');
        else if (act === 'h3') prefixLine('### ');
        else if (act === 'todo') prefixLine('- [ ] ');
        else if (act === 'bullet') prefixLine('- ');
        else if (act === 'numbered') prefixLine('1. ');
        else if (act === 'quote') prefixLine('> ');
        else if (act === 'bold') wrapSelection('**');
        else if (act === 'italic') wrapSelection('*');
        else if (act === 'strike') wrapSelection('~~');
        else if (act === 'code') wrapSelection('`');
        else if (act === 'wikilink') insertTextAtCursor('[[');
        else if (act === 'tag') insertTextAtCursor('#');
        else if (act === 'indent') prefixLine('  ');
        else if (act === 'outdent') {
          const ta = getActiveTextarea();
          if (ta) {
            const ls = ta.value.lastIndexOf('\n', ta.selectionStart - 1) + 1;
            if (ta.value.slice(ls, ls + 2) === '  ') {
              ta.setRangeText('', ls, ls + 2, 'end');
              ta.dispatchEvent(new Event('input', { bubbles: true }));
            }
          }
        }
      }
      setTimeout(syncBarVisibility, 30);
    };

    // Crucial: preventDefault on mousedown/touchstart preserves textarea selection & keeps keyboard open!
    bar.addEventListener('mousedown', (e) => e.preventDefault());
    sub.addEventListener('mousedown', (e) => e.preventDefault());

    bar.addEventListener('click', (e) => {
      const grpBtn = e.target.closest('[data-mkb-group]');
      if (grpBtn) {
        e.preventDefault();
        const g = grpBtn.dataset.mkbGroup;
        window.ObsBlocks?.closeSlashMenu?.();
        if (activeGroup === g && !autoStyleOpen) closeSubmenu();
        else openSubmenu(g, false);
        document.body.classList.toggle('mkb-sub-open', Boolean(activeGroup));
        return;
      }
      const btn = e.target.closest('[data-mkb]');
      if (!btn) return;
      e.preventDefault();
      runAction(btn.dataset.mkb, btn);
    });

    sub.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-mkb]');
      if (!btn) return;
      e.preventDefault();
      runAction(btn.dataset.mkb, btn);
    });
  }

  function bindEvents() {
    window.ObsBlocks.bindEvents();
    setupMobileKeyboardBar();

    const savedMode = localStorage.getItem('obs_editor_mode');
    if (savedMode) setMode(savedMode);
    else setMode('notion');

    document.querySelectorAll('.seg-btn[data-mode]').forEach((b) => {
      b.addEventListener('click', () => setMode(b.dataset.mode));
    });
    document.getElementById('btn-mode-toggle')?.addEventListener('click', () => {
      setMode(currentMode === 'preview' ? lastEditMode : 'preview');
    });
    document.getElementById('editor-more-menu')?.addEventListener('click', (e) => {
      const item = e.target.closest('[data-mode-item]');
      if (item) setMode(item.dataset.modeItem);
    });

    const ta = document.getElementById('note-editor');
    if (ta) {
      ta.addEventListener('input', () => {
        renderPreviewAndInspector(true);
        checkAutocomplete();
        scheduleAutosave();
      });

      ta.addEventListener('keydown', (e) => {
        const popup = document.getElementById('autocomplete-popup');
        const acOpen = popup && !popup.classList.contains('hidden');
        if (acOpen) {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            acSelected = (acSelected + 1) % acItems.length;
            popup.querySelectorAll('.ac-item').forEach((el, i) => el.classList.toggle('selected', i === acSelected));
            return;
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            acSelected = (acSelected - 1 + acItems.length) % acItems.length;
            popup.querySelectorAll('.ac-item').forEach((el, i) => el.classList.toggle('selected', i === acSelected));
            return;
          }
          if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            applyAutocomplete(acSelected);
            return;
          }
          if (e.key === 'Escape') {
            hideAutocomplete();
            return;
          }
        }

        if (e.key === 'Tab') {
          e.preventDefault();
          const start = ta.selectionStart;
          ta.setRangeText('  ', start, ta.selectionEnd, 'end');
          scheduleAutosave();
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
          e.preventDefault();
          wrapSelection('**');
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'i') {
          e.preventDefault();
          wrapSelection('*');
        }
      });

      ta.addEventListener('paste', (e) => {
        const items = e.clipboardData?.items || [];
        for (const item of items) {
          if (item.type.startsWith('image/')) {
            e.preventDefault();
            uploadImageFile(item.getAsFile());
            break;
          }
        }
      });
    }

    document.getElementById('autocomplete-popup')?.addEventListener('click', (e) => {
      const item = e.target.closest('.ac-item');
      if (item) applyAutocomplete(Number(item.dataset.acIdx));
    });

    document.getElementById('md-quickbar')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.dataset.mdSlash) {
        if (currentMode !== 'notion') setMode('notion');
        document.getElementById('btn-append-block')?.click();
        return;
      }
      if (btn.dataset.mdWrap) wrapSelection(btn.dataset.mdWrap);
      else if (btn.dataset.mdPrefix) prefixLine(btn.dataset.mdPrefix);
      else if (btn.dataset.mdInsert) insertTextAtCursor(btn.dataset.mdInsert);
    });

    document.getElementById('btn-save-note')?.addEventListener('click', () => saveCurrent(false));

    document.getElementById('btn-zen-mode')?.addEventListener('click', () => {
      document.body.classList.toggle('zen-mode');
      const active = document.body.classList.contains('zen-mode');
      document.getElementById('btn-zen-mode')?.classList.toggle('active', active);
      window.ObsApp?.showToast(active ? 'Режим фокуса Zen включён (Alt+Z для выхода)' : 'Обычный режим');
    });

    document.getElementById('btn-export-note-md')?.addEventListener('click', () => {
      if (!currentDoc) return;
      const content =
        currentMode === 'notion'
          ? window.ObsBlocks.getMarkdown()
          : document.getElementById('note-editor')?.value || currentDoc.content || '';
      const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      const safeTitle = (currentDoc.meta.title || 'note').replace(/[\\/:*?"<>|]/g, '_');
      a.download = `${safeTitle}.md`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1500);
      window.ObsApp?.showToast(`Скачано: ${safeTitle}.md`);
    });

    document.getElementById('btn-print-note')?.addEventListener('click', () => {
      if (currentMode !== 'preview' && currentMode !== 'notion') {
        renderPreviewAndInspector(true);
      }
      window.print();
    });

    document.getElementById('btn-delete-note')?.addEventListener('click', async () => {
      if (!currentDoc) return;
      if (!confirm(`Удалить заметку «${currentDoc.meta.title}»?`)) return;
      await window.ObsApp?.deleteNote(currentDoc.meta.path);
    });

    const handleRenameTitle = async (e) => {
      if (!currentDoc) return;
      const newName = e.target.value.trim();
      if (!newName || newName === currentDoc.meta.title) return;
      const folder = currentDoc.meta.folder;
      const newPath = folder ? `${folder}/${newName}.md` : `${newName}.md`;
      await window.ObsApp?.renameNote(currentDoc.meta.path, newPath);
    };
    document.getElementById('note-title-input')?.addEventListener('change', handleRenameTitle);
    document.getElementById('notion-page-title')?.addEventListener('change', handleRenameTitle);

    document.getElementById('btn-upload-img')?.addEventListener('click', () => {
      document.getElementById('image-upload-input')?.click();
    });
    document.getElementById('btn-record-voice')?.addEventListener('click', toggleVoiceRecording);
    document.getElementById('voice-rec-pill')?.addEventListener('click', toggleVoiceRecording);
    document.getElementById('mobile-voice-rec-pill')?.addEventListener('click', toggleVoiceRecording);
    document.getElementById('btn-voice-live-stop')?.addEventListener('click', stopVoiceDictation);

    document.getElementById('note-find-input')?.addEventListener('input', (e) => runFind(e.target.value));
    document.getElementById('note-find-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        jumpFind(e.shiftKey ? -1 : 1);
      } else if (e.key === 'Escape') {
        closeFindBar();
      }
    });
    document.getElementById('btn-find-prev')?.addEventListener('click', () => jumpFind(-1));
    document.getElementById('btn-find-next')?.addEventListener('click', () => jumpFind(1));
    document.getElementById('btn-find-close')?.addEventListener('click', closeFindBar);
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && !e.altKey) {
        const notesView = document.getElementById('view-notes');
        const wsEl = document.getElementById('note-workspace');
        if (notesView?.classList.contains('active') && !wsEl?.classList.contains('hidden')) {
          e.preventDefault();
          openFindBar();
        }
      }
    });
    document.getElementById('image-upload-input')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) uploadImageFile(file);
      e.target.value = '';
    });

    document.getElementById('btn-template-note')?.addEventListener('click', async () => {
      const templates = (window.ObsApp?.getNotesMetaList() || []).filter((n) =>
        n.path.startsWith('Templates/')
      );
      if (templates.length === 0) {
        insertTextAtCursor(`\n## ${new Date().toISOString().slice(0, 10)}\n- [ ] \n`);
        return;
      }
      const names = templates.map((t, i) => `${i + 1}. ${t.title}`).join('\n');
      const choice = prompt(`Выберите номер шаблона:\n${names}`, '1');
      const idx = Number(choice) - 1;
      if (idx >= 0 && templates[idx]) {
        try {
          const tpl = await window.ObsApp?.fetchNoteDoc(templates[idx].path);
          if (tpl) {
            const snippet = window.ObsApp?.expandTemplateVars
              ? window.ObsApp.expandTemplateVars(tpl.content, currentDoc?.meta?.title || '')
              : tpl.content.replace(/\{\{date\}\}/g, new Date().toISOString().slice(0, 10));
            if (currentMode === 'notion') {
              const md = `${window.ObsBlocks.getMarkdown().trimEnd()}\n\n${snippet}`;
              window.ObsBlocks.loadMarkdown(md, onBlocksChanged);
              onBlocksChanged(md);
            } else {
              insertTextAtCursor(snippet);
            }
          }
        } catch {}
      }
    });

    const inspPanel = document.getElementById('inspector-panel');
    const inspBtn = document.getElementById('btn-toggle-inspector');
    const savedInspW = Number(localStorage.getItem('obs_inspector_w'));
    let lastGoodInspW = savedInspW >= 220 && savedInspW <= 480 ? savedInspW : 272;
    document.documentElement.style.setProperty('--inspector-w', `${lastGoodInspW}px`);

    if (inspPanel && localStorage.getItem('obs_inspector_collapsed') === '1' && window.innerWidth > 860) {
      inspPanel.classList.add('collapsed');
      document.body.classList.add('inspector-collapsed');
      inspBtn?.classList.remove('active');
    } else {
      document.body.classList.remove('inspector-collapsed');
      inspBtn?.classList.toggle('active', Boolean(inspPanel && !inspPanel.classList.contains('collapsed')));
    }

    const collapseDesktopInspector = () => {
      const panel = document.getElementById('inspector-panel');
      if (!panel) return;
      panel.classList.add('collapsed');
      document.body.classList.add('inspector-collapsed');
      document.documentElement.style.setProperty('--inspector-w', `${lastGoodInspW}px`);
      localStorage.setItem('obs_inspector_collapsed', '1');
      document.getElementById('btn-toggle-inspector')?.classList.remove('active');
    };

    const toggleInspector = () => {
      const panel = document.getElementById('inspector-panel');
      const backdrop = document.getElementById('sidebar-backdrop');
      if (!panel) return;
      if (window.innerWidth <= 860) {
        const open = panel.classList.toggle('mobile-show');
        backdrop?.classList.toggle('hidden', !open);
      } else {
        const collapsed = panel.classList.toggle('collapsed');
        document.body.classList.toggle('inspector-collapsed', collapsed);
        document.documentElement.style.setProperty('--inspector-w', `${lastGoodInspW}px`);
        localStorage.setItem('obs_inspector_collapsed', collapsed ? '1' : '0');
        document.getElementById('btn-toggle-inspector')?.classList.toggle('active', !collapsed);
      }
    };
    document.getElementById('btn-toggle-inspector')?.addEventListener('click', toggleInspector);
    document.getElementById('btn-mobile-inspector')?.addEventListener('click', toggleInspector);
    document.getElementById('btn-close-inspector-mobile')?.addEventListener('click', () => {
      document.getElementById('inspector-panel')?.classList.remove('mobile-show');
      document.getElementById('sidebar-backdrop')?.classList.add('hidden');
    });

    const inspResizer = document.getElementById('inspector-resizer');
    if (inspResizer) {
      let dragging = false;
      let dragPointerId = null;
      const applyInspW = (px) => {
        const clamped = Math.max(220, Math.min(480, Math.round(px)));
        lastGoodInspW = clamped;
        document.documentElement.style.setProperty('--inspector-w', `${clamped}px`);
        return clamped;
      };
      inspResizer.addEventListener('pointerdown', (e) => {
        if (window.innerWidth <= 860) return;
        e.preventDefault();
        dragging = true;
        dragPointerId = e.pointerId;
        document.body.classList.add('resizing-inspector');
        inspResizer.setPointerCapture?.(e.pointerId);
      });
      window.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const w = window.innerWidth - e.clientX;
        if (w < 130) {
          dragging = false;
          document.body.classList.remove('resizing-inspector');
          if (dragPointerId !== null) inspResizer.releasePointerCapture?.(dragPointerId);
          dragPointerId = null;
          collapseDesktopInspector();
          return;
        }
        applyInspW(w);
      });
      window.addEventListener('pointerup', (e) => {
        if (!dragging) return;
        dragging = false;
        dragPointerId = null;
        document.body.classList.remove('resizing-inspector');
        const finalW = applyInspW(window.innerWidth - e.clientX);
        localStorage.setItem('obs_inspector_w', String(finalW));
      });
      inspResizer.addEventListener('dblclick', () => {
        applyInspW(272);
        localStorage.setItem('obs_inspector_w', '272');
      });
    }

    document.getElementById('note-preview')?.addEventListener('click', (e) => {
      const copyBtn = e.target.closest('.md-copy-btn');
      if (copyBtn) {
        const codeEl = copyBtn.closest('.md-code-block')?.querySelector('code');
        if (codeEl) {
          navigator.clipboard?.writeText(codeEl.textContent || '');
          copyBtn.textContent = 'Скопировано';
          setTimeout(() => {
            copyBtn.textContent = 'Копировать';
          }, 1500);
        }
        return;
      }

      const cb = e.target.closest('input[type="checkbox"][data-task-line]');
      if (cb && ta) {
        const lineIdx = Number(cb.dataset.taskLine);
        const lines = ta.value.replace(/\r\n/g, '\n').split('\n');
        if (lines[lineIdx] !== undefined) {
          lines[lineIdx] = cb.checked
            ? lines[lineIdx].replace(/\[ \]/, '[x]')
            : lines[lineIdx].replace(/\[[xX]\]/, '[ ]');
          ta.value = lines.join('\n');
          renderPreviewAndInspector(true);
          scheduleAutosave();
        }
        return;
      }

      const wl = e.target.closest('a[data-wikilink]');
      if (wl) {
        e.preventDefault();
        window.ObsApp?.createOrOpenWikilink(wl.dataset.wikilink);
        return;
      }

      const tg = e.target.closest('a[data-tag]');
      if (tg) {
        e.preventDefault();
        window.ObsApp?.searchByTag(tg.dataset.tag);
      }
    });

    document.getElementById('inspector-panel')?.addEventListener('click', (e) => {
      const pEl = e.target.closest('[data-open-path]');
      if (pEl) {
        window.ObsApp?.openNote(pEl.dataset.openPath);
        return;
      }
      const wEl = e.target.closest('[data-open-wikilink]');
      if (wEl) {
        window.ObsApp?.createOrOpenWikilink(wEl.dataset.openWikilink);
        return;
      }
      const hEl = e.target.closest('[data-scroll-line]');
      if (hEl) {
        if (currentMode === 'notion') {
          const headings = document.querySelectorAll('.blk-type-h1, .blk-type-h2, .blk-type-h3');
          const txt = hEl.textContent?.trim();
          for (const node of headings) {
            if (node.textContent?.trim() === txt) {
              node.scrollIntoView({ behavior: 'smooth', block: 'center' });
              break;
            }
          }
        } else {
          const target = document.getElementById(`h-${hEl.dataset.scrollLine}`);
          if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        return;
      }
      const diffBtn = e.target.closest('[data-diff-ver]');
      if (diffBtn && currentDoc) {
        const vid = diffBtn.dataset.diffVer;
        window.ObsSync.apiFetch(
          `/api/notes/history?path=${encodeURIComponent(currentDoc.meta.path)}&version_id=${encodeURIComponent(vid)}`
        )
          .then((res) => {
            const modal = document.getElementById('modal-version-diff');
            const body = document.getElementById('version-diff-body');
            const titleEl = document.getElementById('version-diff-title');
            const restModalBtn = document.getElementById('btn-diff-restore');
            if (!modal || !body) return;
            const currentText =
              currentMode === 'notion'
                ? window.ObsBlocks.getMarkdown()
                : document.getElementById('note-editor')?.value || currentDoc.content;
            const ops = computeLineDiff(res.content || '', currentText || '');
            if (titleEl) {
              const dt = new Date(Number(vid)).toLocaleString('ru-RU');
              titleEl.textContent = `Сравнение версии от ${dt} с текущим текстом`;
            }
            if (restModalBtn) restModalBtn.dataset.restoreVid = vid;
            body.innerHTML = ops
              .map((op) => {
                const cls = op.type === 'add' ? 'diff-add' : op.type === 'del' ? 'diff-del' : 'diff-eq';
                const pfx = op.type === 'add' ? '+ ' : op.type === 'del' ? '- ' : '  ';
                return `<div class="diff-line ${cls}">${pfx}${window.ObsMarkdown.escHtml(op.text || ' ')}</div>`;
              })
              .join('');
            modal.classList.remove('hidden');
          })
          .catch((err) => window.ObsApp?.showToast(err.message));
        return;
      }

      const restBtn = e.target.closest('[data-restore-ver]');
      if (restBtn && currentDoc) {
        const vid = restBtn.dataset.restoreVer;
        if (!confirm('Восстановить эту версию заметки? Текущий текст сохранится в истории.')) return;
        window.ObsSync.apiFetch('/api/notes/history/restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: currentDoc.meta.path, version_id: vid })
        })
          .then((doc) => {
            loadDocument(doc);
            window.ObsApp?.showToast('Версия восстановлена');
          })
          .catch((err) => window.ObsApp?.showToast(err.message));
      }
    });

    document.getElementById('btn-close-diff-modal')?.addEventListener('click', () => {
      document.getElementById('modal-version-diff')?.classList.add('hidden');
    });
    document.getElementById('btn-close-diff-2')?.addEventListener('click', () => {
      document.getElementById('modal-version-diff')?.classList.add('hidden');
    });
    document.getElementById('btn-diff-restore')?.addEventListener('click', (e) => {
      const vid = e.currentTarget.dataset.restoreVid;
      if (!vid || !currentDoc) return;
      if (!confirm('Восстановить эту версию заметки? Текущий текст сохранится в истории.')) return;
      window.ObsSync.apiFetch('/api/notes/history/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: currentDoc.meta.path, version_id: vid })
      })
        .then((doc) => {
          document.getElementById('modal-version-diff')?.classList.add('hidden');
          loadDocument(doc);
          window.ObsApp?.showToast('Версия восстановлена');
        })
        .catch((err) => window.ObsApp?.showToast(err.message));
    });
  }

  function getCurrentContent() {
    if (!currentDoc) return null;
    if (currentMode === 'notion') return window.ObsBlocks.getMarkdown();
    const ta = document.getElementById('note-editor');
    return ta ? ta.value : currentDoc.content;
  }

  return {
    loadDocument,
    saveCurrent,
    setMode,
    getMode: () => currentMode,
    isDirty: () => dirty,
    getCurrentDoc: () => currentDoc,
    getCurrentContent,
    refreshLocalGraph: () => renderPreviewAndInspector(false),
    wrapSelection,
    prefixLine,
    insertTextAtCursor,
    bindEvents
  };
})();
