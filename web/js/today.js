window.ObsToday = (() => {
  let taskFilter = 'open';
  let taskQuery = '';
  let taskTag = '';
  let cachedTasks = [];

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function todayYmd() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function parseTasksFromDocs(docs) {
    const out = [];
    for (const doc of docs || []) {
      const path = doc?.meta?.path;
      if (!path || typeof doc.content !== 'string') continue;
      const lines = doc.content.replace(/\r\n/g, '\n').split('\n');
      const title = doc.meta.title || path.split('/').pop().replace(/\.md$/i, '');
      const folder = path.includes('/') ? path.split('/').slice(0, -1).join('/') : '';
      const isDaily = /^Daily\//i.test(path);
      const docTags = Array.isArray(doc.meta.tags) ? doc.meta.tags : [];
      let inFence = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (/^(`{3,}|~{3,})/.test(trimmed)) {
          inFence = !inFence;
          continue;
        }
        if (inFence) continue;
        const m = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/);
        if (!m) continue;
        const done = m[1].toLowerCase() === 'x';
        const text = m[2].trim();
        if (!text) continue;
        const inlineTags = [...text.matchAll(/(?:^|\s)#([A-Za-zА-Яа-яЁё0-9_/-]+)/g)].map((t) => t[1].toLowerCase());
        const tags = [...new Set([...docTags.map((t) => String(t).toLowerCase()), ...inlineTags])];
        out.push({ path, title, folder, isDaily, lineIdx: i, done, text, tags });
      }
    }
    return out;
  }

  async function loadAllNoteDocs() {
    try {
      const list = await window.ObsDB.getAllNotes();
      if (Array.isArray(list) && list.length > 0) return list;
    } catch {}
    const map = window.ObsApp?.getNotesDocsMap?.();
    if (!map) return [];
    const seen = new Set();
    const out = [];
    for (const d of map.values()) {
      const p = d?.meta?.path;
      if (!p || seen.has(p)) continue;
      seen.add(p);
      out.push(d);
    }
    return out;
  }

  async function toggleTask(path, lineIdx, expectedText, checked) {
    try {
      const doc = (await window.ObsDB.getNote(path)) || (await window.ObsApp?.fetchNoteDoc?.(path));
      if (!doc) return;
      const lines = doc.content.replace(/\r\n/g, '\n').split('\n');
      let targetIdx = lineIdx;
      const isTaskLine = (l) => /^\s*[-*+]\s+\[[ xX]\]\s+/.test(l || '');
      if (!isTaskLine(lines[targetIdx]) || !lines[targetIdx].includes(expectedText.slice(0, 24))) {
        const found = lines.findIndex((l) => isTaskLine(l) && l.trim().endsWith(expectedText));
        if (found >= 0) targetIdx = found;
        else if (!isTaskLine(lines[targetIdx])) {
          window.ObsApp?.showToast?.('Строка задачи изменилась — список обновлён');
          await refresh();
          return;
        }
      }
      lines[targetIdx] = checked
        ? lines[targetIdx].replace(/\[ \]/, '[x]')
        : lines[targetIdx].replace(/\[[xX]\]/, '[ ]');
      const newContent = lines.join('\n');
      const updatedLocal = {
        ...doc,
        meta: window.ObsMarkdown?.extractLocalMeta?.(path, newContent) || doc.meta,
        content: newContent
      };

      try {
        const saved = await window.ObsSync.apiFetch('/api/notes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, content: newContent, base_hash: doc.meta?.hash || null })
        });
        await window.ObsDB.putNote(saved);
        window.ObsApp?.indexDoc?.(saved);
        if (window.ObsEditor?.getCurrentDoc?.()?.meta?.path === path) {
          window.ObsEditor.loadDocument(saved);
        }
      } catch (err) {
        await window.ObsDB.putNote(updatedLocal);
        window.ObsApp?.indexDoc?.(updatedLocal);
        if (err?.isOffline) {
          await window.ObsDB.queueNoteChange({
            path,
            content: newContent,
            deleted: false,
            base_hash: doc.meta?.hash || null,
            client_updated_at: Date.now()
          });
          await window.ObsSync.refreshPendingBadge?.();
          window.ObsGDrive?.scheduleAutoSync?.();
        }
        if (window.ObsEditor?.getCurrentDoc?.()?.meta?.path === path) {
          window.ObsEditor.loadDocument(updatedLocal);
        }
      }
      await refresh();
      await renderNewTabSummary();
    } catch (err) {
      window.ObsApp?.showToast?.(`Не удалось обновить задачу: ${err.message}`);
    }
  }

  async function addQuickDailyTask() {
    const input = document.getElementById('today-quick-task-input');
    const text = input?.value?.trim();
    if (!text) return;
    const ymd = todayYmd();
    const path = `Daily/${ymd}.md`;
    const existing = (await window.ObsDB.getNote(path)) || (await window.ObsApp?.fetchNoteDoc?.(path));
    let newContent = '';
    let baseHash = null;
    if (existing) {
      baseHash = existing.meta?.hash || null;
      const body = existing.content.replace(/\r\n/g, '\n');
      newContent = `${body.replace(/\s*$/, '')}\n- [ ] ${text}\n`;
    } else {
      newContent = `---\ntags: [daily]\ndate: ${ymd}\n---\n\n# ${ymd}\n\n## Задачи\n- [ ] ${text}\n`;
    }

    try {
      const saved = await window.ObsSync.apiFetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, content: newContent, base_hash: baseHash })
      });
      await window.ObsDB.putNote(saved);
      window.ObsApp?.indexDoc?.(saved);
      await window.ObsApp?.refreshMetadataOnly?.();
    } catch {
      const doc = {
        meta: window.ObsMarkdown?.extractLocalMeta?.(path, newContent) || { path, title: ymd, tags: ['daily'] },
        content: newContent,
        backlinks: [],
        outgoing_links: []
      };
      await window.ObsDB.putNote(doc);
      window.ObsApp?.indexDoc?.(doc);
      await window.ObsDB.queueNoteChange({
        path,
        content: newContent,
        deleted: false,
        base_hash: baseHash,
        client_updated_at: Date.now()
      });
      await window.ObsSync.refreshPendingBadge?.();
      await window.ObsApp?.reloadFromCache?.(false);
      window.ObsGDrive?.scheduleAutoSync?.();
    }
    input.value = '';
    window.ObsApp?.showToast?.(`Добавлено в ${path}`);
    await refresh();
    await renderNewTabSummary();
  }

  function renderTasksList() {
    const listEl = document.getElementById('today-tasks-list');
    const tagsEl = document.getElementById('today-task-tags');
    const countEl = document.getElementById('today-tasks-count');
    if (!listEl) return;

    const openCount = cachedTasks.filter((t) => !t.done).length;
    if (countEl) countEl.textContent = `${openCount} откр.`;

    const tagCounts = new Map();
    for (const t of cachedTasks) {
      if (taskFilter === 'open' && t.done) continue;
      if (taskFilter === 'done' && !t.done) continue;
      for (const tg of t.tags) {
        tagCounts.set(tg, (tagCounts.get(tg) || 0) + 1);
      }
    }
    if (tagsEl) {
      const topTags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
      if (topTags.length === 0 && !taskTag) {
        tagsEl.innerHTML = '';
      } else {
        tagsEl.innerHTML = [
          `<button type="button" class="pill ${taskTag === '' ? 'active' : ''}" data-today-tag="">Все теги</button>`,
          ...topTags.map(
            ([tg, cnt]) =>
              `<button type="button" class="pill ${taskTag === tg ? 'active' : ''}" data-today-tag="${esc(tg)}">#${esc(tg)} <span class="muted">${cnt}</span></button>`
          )
        ].join('');
      }
    }

    const q = taskQuery.trim().toLowerCase();
    const filtered = cachedTasks
      .filter((t) => {
        if (taskFilter === 'open' && t.done) return false;
        if (taskFilter === 'done' && !t.done) return false;
        if (taskTag && !t.tags.includes(taskTag)) return false;
        if (q && !t.text.toLowerCase().includes(q) && !t.title.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => {
        if (a.done !== b.done) return a.done ? 1 : -1;
        if (a.isDaily !== b.isDaily) return a.isDaily ? -1 : 1;
        return a.path.localeCompare(b.path) || a.lineIdx - b.lineIdx;
      });

    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="muted">${taskFilter === 'open' ? 'Все задачи выполнены — отличная работа!' : 'Задач по фильтру не найдено.'}</div>`;
      return;
    }

    listEl.innerHTML = filtered
      .slice(0, 120)
      .map(
        (t) => `
      <div class="today-task-row ${t.done ? 'done' : ''}">
        <label class="today-task-check">
          <input type="checkbox" ${t.done ? 'checked' : ''} data-task-path="${esc(t.path)}" data-task-line="${t.lineIdx}" data-task-text="${esc(t.text)}" />
          <span class="today-task-text">${esc(t.text)}</span>
        </label>
        <button type="button" class="today-task-source" data-open-note-path="${esc(t.path)}" title="${esc(t.path)}">${esc(t.title)}</button>
      </div>`
      )
      .join('');
  }

  function renderCalendarCards() {
    const ov = window.ObsCalendar?.getTodayOverview?.();
    const dateSub = document.getElementById('today-date-sub');
    const friendsEl = document.getElementById('today-friends-list');
    const eventsEl = document.getElementById('today-events-list');
    const freeBadge = document.getElementById('today-free-badge');
    const eventsBadge = document.getElementById('today-events-badge');

    const ymd = ov?.date || todayYmd();
    if (dateSub) {
      dateSub.textContent = ov?.label || new Date().toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });
    }

    const freeList = ov?.friendsFree || [];
    const busyList = ov?.friendsBusy || [];
    if (freeBadge) freeBadge.textContent = `${freeList.length} свободны`;
    if (friendsEl) {
      if (freeList.length === 0 && busyList.length === 0) {
        friendsEl.innerHTML = '<div class="muted">Добавьте графики друзей в календаре — здесь сразу появится, кто сегодня свободен.</div>';
      } else {
        const rows = [
          ...freeList.map(
            (f) => `<div class="today-friend-row"><span class="today-friend-name">${esc(f.name)}</span><span class="status-badge free">${esc(f.note || 'Свободен')}</span></div>`
          ),
          ...busyList.map(
            (f) => `<div class="today-friend-row busy"><span class="today-friend-name">${esc(f.name)}</span><span class="status-badge busy">${esc(f.note || 'Занят')}</span></div>`
          )
        ];
        if (ov?.mutualSlots?.length > 0) {
          rows.push(
            `<div class="today-mutual-tip">${window.ObsIcons.svg('sparkles', 13)} Общие окна сегодня: <strong>${ov.mutualSlots
              .slice(0, 3)
              .map((s) => `${s.start_time}–${s.end_time}`)
              .join(', ')}</strong></div>`
          );
        }
        friendsEl.innerHTML = rows.join('');
      }
    }

    const myBlocks = ov?.myBlocks || [];
    if (eventsBadge) eventsBadge.textContent = `${myBlocks.length}`;
    if (eventsEl) {
      if (myBlocks.length === 0) {
        eventsEl.innerHTML = '<div class="muted">На сегодня событий в календаре нет.</div>';
      } else {
        eventsEl.innerHTML = myBlocks
          .map(
            (iv) => `
          <div class="today-event-row">
            <div class="today-event-main">
              <span class="today-event-time">${esc(iv.start_time)}–${esc(iv.end_time)}</span>
              <span class="today-event-title">${esc(iv.label)}</span>
            </div>
            <button type="button" class="btn small" data-today-meeting-date="${esc(ymd)}" data-today-meeting-time="${esc(iv.start_time)}–${esc(iv.end_time)}" data-today-meeting-title="${esc(iv.label)}" title="Создать или открыть заметку встречи">
              ${window.ObsIcons.svg('fileText', 12)} Заметка
            </button>
          </div>`
          )
          .join('');
      }
    }
  }

  async function refresh() {
    renderCalendarCards();
    const docs = await loadAllNoteDocs();
    cachedTasks = parseTasksFromDocs(docs);
    renderTasksList();
  }

  async function renderNewTabSummary() {
    const el = document.getElementById('new-tab-today-summary');
    if (!el) return;
    const docs = await loadAllNoteDocs();
    const openTasks = parseTasksFromDocs(docs).filter((t) => !t.done).length;
    const ov = window.ObsCalendar?.getTodayOverview?.();
    const freeCount = ov?.friendsFree?.length || 0;
    const evCount = ov?.myBlocks?.length || 0;
    el.innerHTML = `
      <button type="button" class="nt-summary-chip" data-nt-act="today">
        <span class="nt-sum-val">${openTasks}</span>
        <span class="nt-sum-lbl">задач открыто</span>
      </button>
      <button type="button" class="nt-summary-chip" data-nt-act="today">
        <span class="nt-sum-val">${freeCount}</span>
        <span class="nt-sum-lbl">друзей свободны</span>
      </button>
      <button type="button" class="nt-summary-chip" data-nt-act="calendar">
        <span class="nt-sum-val">${evCount}</span>
        <span class="nt-sum-lbl">планов сегодня</span>
      </button>`;
  }

  function bindEvents() {
    document.getElementById('btn-today-refresh')?.addEventListener('click', refresh);
    document.getElementById('btn-today-open-daily')?.addEventListener('click', () => {
      document.getElementById('btn-daily-ribbon')?.click();
    });
    document.getElementById('btn-today-open-cal')?.addEventListener('click', () => {
      window.ObsApp?.switchView?.('calendar');
    });
    document.getElementById('btn-today-find-slot')?.addEventListener('click', () => {
      window.ObsApp?.switchView?.('calendar');
      document.querySelector('.cal-tab[data-cal-tab="mutual"]')?.click();
    });
    document.getElementById('btn-today-add-task')?.addEventListener('click', addQuickDailyTask);
    document.getElementById('today-quick-task-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addQuickDailyTask();
      }
    });
    document.getElementById('today-task-search')?.addEventListener('input', (e) => {
      taskQuery = e.target.value || '';
      renderTasksList();
    });
    document.querySelectorAll('[data-today-filter]').forEach((b) => {
      b.addEventListener('click', () => {
        taskFilter = b.dataset.todayFilter;
        document.querySelectorAll('[data-today-filter]').forEach((x) => x.classList.toggle('active', x === b));
        renderTasksList();
      });
    });
    document.getElementById('today-task-tags')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-today-tag]');
      if (!btn) return;
      taskTag = btn.dataset.todayTag || '';
      renderTasksList();
    });
    document.getElementById('today-tasks-list')?.addEventListener('change', (e) => {
      const cb = e.target.closest('input[type="checkbox"][data-task-path]');
      if (!cb) return;
      toggleTask(cb.dataset.taskPath, Number(cb.dataset.taskLine), cb.dataset.taskText || '', cb.checked);
    });
    document.getElementById('today-tasks-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-open-note-path]');
      if (!btn) return;
      window.ObsApp?.openNote?.(btn.dataset.openNotePath);
      window.ObsApp?.switchView?.('notes');
    });
    document.getElementById('today-events-list')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-today-meeting-date]');
      if (!btn) return;
      const d = btn.dataset.todayMeetingDate;
      const t = btn.dataset.todayMeetingTime;
      const rawTitle = btn.dataset.todayMeetingTitle || 'Встреча';
      const safeTitle = rawTitle.replace(/[\\/:*?"<>|]/g, '-').trim().slice(0, 48);
      const path = `Встречи/${d} ${safeTitle}.md`;
      const content = `---\ntags: [meeting]\ndate: ${d}\ntime: "${t}"\n---\n\n# ${rawTitle}\n\n- **Дата**: ${d}\n- **Время**: ${t}\n\n## Заметки и итоги\n- [ ] \n`;
      const existing = await window.ObsApp?.fetchNoteDoc?.(path);
      if (existing) await window.ObsApp?.openNote?.(path);
      else await window.ObsApp?.createAndOpenNote?.(path, content);
      window.ObsApp?.switchView?.('notes');
    });
  }

  return { bindEvents, refresh, renderNewTabSummary, parseTasksFromDocs };
})();
