window.ObsDatabase = (() => {
  let viewMode = 'table'; // 'table' | 'kanban'
  let allDocs = [];
  let dragPath = null;

  const STATUSES = ['Без статуса', 'План', 'В работе', 'Готово'];
  const esc = (s) => (window.ObsMarkdown?.escHtml ? window.ObsMarkdown.escHtml(s ?? '') : String(s ?? ''));

  function getDocStatus(doc) {
    const raw = doc.meta?.properties?.status;
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
    return 'Без статуса';
  }

  function getDocDate(doc) {
    const raw = doc.meta?.properties?.date;
    return typeof raw === 'string' ? raw.trim() : '';
  }

  function updateFrontmatterProperty(markdown, key, value) {
    const norm = (markdown || '').replace(/\r\n/g, '\n');
    const lines = norm.split('\n');
    const cleanVal = value === 'Без статуса' ? '' : String(value ?? '').trim();

    if (lines[0]?.trim() === '---') {
      let endIdx = -1;
      for (let i = 1; i < lines.length; i++) {
        const t = lines[i].trim();
        if (t === '---' || t === '...') {
          endIdx = i;
          break;
        }
      }
      if (endIdx !== -1) {
        let foundIdx = -1;
        for (let i = 1; i < endIdx; i++) {
          if (lines[i].startsWith(`${key}:`)) {
            foundIdx = i;
            break;
          }
        }
        if (foundIdx !== -1) {
          if (!cleanVal) lines.splice(foundIdx, 1);
          else lines[foundIdx] = `${key}: ${cleanVal}`;
        } else if (cleanVal) {
          lines.splice(endIdx, 0, `${key}: ${cleanVal}`);
        }
        return lines.join('\n');
      }
    }

    if (!cleanVal) return norm;
    return `---\n${key}: ${cleanVal}\n---\n\n${norm}`;
  }

  async function saveDocProperty(path, key, value) {
    const doc = allDocs.find((d) => d.meta.path === path);
    if (!doc) return;
    const newContent = updateFrontmatterProperty(doc.content, key, value);
    try {
      const saved = await window.ObsSync.apiFetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, content: newContent, base_hash: doc.meta.hash })
      });
      await window.ObsDB.putNote(saved);
      await loadAndRender();
      await window.ObsApp?.refreshMetadataOnly();
      window.ObsApp?.showToast('Свойство обновлено');
    } catch (err) {
      if (err.isOffline) {
        const localMeta = window.ObsMarkdown.extractLocalMeta(path, newContent);
        localMeta.hash = doc.meta.hash;
        const updated = { ...doc, meta: localMeta, content: newContent };
        await window.ObsDB.putNote(updated);
        await window.ObsDB.queueNoteChange({
          path,
          content: newContent,
          deleted: false,
          base_hash: doc.meta.hash,
          client_updated_at: Date.now()
        });
        await window.ObsSync.refreshPendingBadge();
        await window.ObsApp?.reloadFromCache(false);
        await loadAndRender();
        window.ObsGDrive?.scheduleAutoSync?.();
        window.ObsApp?.showToast('Свойство обновлено');
      } else {
        window.ObsApp?.showToast(err.message);
      }
    }
  }

  async function loadAndRender() {
    try {
      allDocs = await window.ObsSync.apiFetch('/api/notes/all');
      await window.ObsDB.replaceAllNotes(allDocs);
    } catch {
      allDocs = await window.ObsDB.getAllNotes();
    }
    populateFilters();
    render();
  }

  function populateFilters() {
    const folderSel = document.getElementById('db-folder-filter');
    const tagSel = document.getElementById('db-tag-filter');
    if (folderSel) {
      const prev = folderSel.value;
      const folders = Array.from(new Set(allDocs.map((d) => d.meta.folder).filter(Boolean))).sort();
      folderSel.innerHTML =
        '<option value="">Все папки</option>' +
        folders.map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join('');
      folderSel.value = prev;
    }
    if (tagSel) {
      const prev = tagSel.value;
      const tags = Array.from(new Set(allDocs.flatMap((d) => d.meta.tags || []))).sort();
      tagSel.innerHTML =
        '<option value="">Все теги</option>' +
        tags.map((t) => `<option value="${esc(t)}">#${esc(t)}</option>`).join('');
      tagSel.value = prev;
    }
  }

  function filteredDocs() {
    const q = (document.getElementById('db-search-input')?.value || '').trim().toLowerCase();
    const folder = document.getElementById('db-folder-filter')?.value || '';
    const tag = document.getElementById('db-tag-filter')?.value || '';

    return allDocs.filter((d) => {
      if (folder && d.meta.folder !== folder && !d.meta.folder.startsWith(`${folder}/`)) return false;
      if (tag && !(d.meta.tags || []).includes(tag)) return false;
      if (q && !d.meta.title.toLowerCase().includes(q) && !d.content.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function statusClass(st) {
    if (st === 'Готово') return 'free';
    if (st === 'В работе') return 'tentative';
    if (st === 'План') return 'sleep';
    return '';
  }

  function render() {
    const host = document.getElementById('db-content-area');
    if (!host) return;
    const docs = filteredDocs();

    if (viewMode === 'table') {
      const rowsHtml = docs
        .map((d) => {
          const st = getDocStatus(d);
          const dt = getDocDate(d);
          const tags = (d.meta.tags || []).map((t) => `<span class="inline-tag">#${esc(t)}</span>`).join(' ');
          const tasksStr = d.meta.tasks_total > 0 ? `${d.meta.tasks_done}/${d.meta.tasks_total}` : '—';
          return `
            <tr>
              <td>
                <a href="#" class="db-note-link" data-db-open="${esc(d.meta.path)}">${window.ObsIcons.svg('fileText', 14)} ${esc(d.meta.title)}</a>
              </td>
              <td class="muted">${esc(d.meta.folder || '/')}</td>
              <td>
                <select class="db-status-sel ${statusClass(st)}" data-db-status="${esc(d.meta.path)}">
                  ${STATUSES.map((s) => `<option value="${esc(s)}" ${s === st ? 'selected' : ''}>${esc(s)}</option>`).join('')}
                </select>
              </td>
              <td>
                <input type="date" class="db-date-inp" data-db-date="${esc(d.meta.path)}" value="${esc(dt)}" />
              </td>
              <td>${tags || '<span class="muted">—</span>'}</td>
              <td class="muted">${tasksStr}</td>
            </tr>`;
        })
        .join('');

      host.innerHTML = `
        <div class="db-table-wrap">
          <table class="db-table">
            <thead>
              <tr>
                <th>Заметка (${docs.length})</th>
                <th>Папка</th>
                <th>Статус</th>
                <th>Дата</th>
                <th>Теги</th>
                <th>Задачи</th>
              </tr>
            </thead>
            <tbody>${rowsHtml || '<tr><td colspan="6" class="muted" style="text-align:center;padding:24px;">Нет заметок по фильтру</td></tr>'}</tbody>
          </table>
        </div>
      `;
    } else {
      const colsHtml = STATUSES.map((colStatus) => {
        const colDocs = docs.filter((d) => getDocStatus(d) === colStatus);
        const cardsHtml = colDocs
          .map((d) => {
            const dt = getDocDate(d);
            const tags = (d.meta.tags || []).slice(0, 3).map((t) => `<span class="inline-tag">#${esc(t)}</span>`).join(' ');
            return `
              <div class="kanban-card" draggable="true" data-kb-path="${esc(d.meta.path)}">
                <div class="kanban-card-title" data-db-open="${esc(d.meta.path)}">${esc(d.meta.title)}</div>
                <div class="muted" style="font-size:11px;">${esc(d.meta.folder || 'Vault')}${dt ? ' • ' + esc(dt) : ''}</div>
                ${tags ? `<div class="kanban-tags">${tags}</div>` : ''}
                <div class="kanban-card-foot">
                  <span class="muted" style="font-size:11px;">${d.meta.tasks_total > 0 ? `Задачи ${d.meta.tasks_done}/${d.meta.tasks_total}` : `${d.meta.word_count} слов`}</span>
                  <select class="db-status-sel small" data-db-status="${esc(d.meta.path)}">
                    ${STATUSES.map((s) => `<option value="${esc(s)}" ${s === colStatus ? 'selected' : ''}>${esc(s)}</option>`).join('')}
                  </select>
                </div>
              </div>`;
          })
          .join('');

        return `
          <div class="kanban-col" data-kb-col="${esc(colStatus)}">
            <div class="kanban-col-hdr">
              <span class="status-badge ${statusClass(colStatus)}">${esc(colStatus)}</span>
              <span class="muted">${colDocs.length}</span>
            </div>
            <div class="kanban-col-body">${cardsHtml}</div>
            <button type="button" class="btn-ghost small full-width" data-kb-new="${esc(colStatus)}">${window.ObsIcons.svg('plus', 13)} Новая карточка</button>
          </div>`;
      }).join('');

      host.innerHTML = `<div class="kanban-board">${colsHtml}</div>`;
    }
  }

  function bindEvents() {
    document.querySelectorAll('[data-db-mode]').forEach((b) => {
      b.addEventListener('click', () => {
        viewMode = b.dataset.dbMode;
        document.querySelectorAll('[data-db-mode]').forEach((x) => x.classList.toggle('active', x === b));
        render();
      });
    });

    document.getElementById('db-search-input')?.addEventListener('input', render);
    document.getElementById('db-folder-filter')?.addEventListener('change', render);
    document.getElementById('db-tag-filter')?.addEventListener('change', render);

    const area = document.getElementById('db-content-area');
    if (!area) return;

    area.addEventListener('click', async (e) => {
      const openEl = e.target.closest('[data-db-open]');
      if (openEl) {
        e.preventDefault();
        await window.ObsApp?.openNote(openEl.dataset.dbOpen);
        window.ObsApp?.switchView('notes');
        return;
      }
      const newBtn = e.target.closest('[data-kb-new]');
      if (newBtn) {
        const status = newBtn.dataset.kbNew;
        const name = prompt(`Название новой карточки (${status}):`);
        if (!name || !name.trim()) return;
        const folder = document.getElementById('db-folder-filter')?.value || '';
        const path = folder ? `${folder}/${name.trim()}.md` : `${name.trim()}.md`;
        const stLine = status === 'Без статуса' ? '' : `status: ${status}\n`;
        const content = `---\n${stLine}date: ${new Date().toISOString().slice(0, 10)}\n---\n\n# ${name.trim()}\n\n`;
        await window.ObsApp?.createAndOpenNote(path, content);
        window.ObsApp?.switchView('notes');
      }
    });

    area.addEventListener('change', (e) => {
      const stSel = e.target.closest('[data-db-status]');
      if (stSel) {
        saveDocProperty(stSel.dataset.dbStatus, 'status', stSel.value);
        return;
      }
      const dtInp = e.target.closest('[data-db-date]');
      if (dtInp) {
        saveDocProperty(dtInp.dataset.dbDate, 'date', dtInp.value);
      }
    });

    area.addEventListener('dragstart', (e) => {
      const card = e.target.closest('.kanban-card[data-kb-path]');
      if (!card) return;
      dragPath = card.dataset.kbPath;
      card.classList.add('dragging');
    });
    area.addEventListener('dragover', (e) => {
      if (!dragPath) return;
      const col = e.target.closest('.kanban-col[data-kb-col]');
      if (col) {
        e.preventDefault();
        area.querySelectorAll('.kanban-col.drag-over').forEach((c) => c.classList.remove('drag-over'));
        col.classList.add('drag-over');
      }
    });
    area.addEventListener('drop', (e) => {
      if (!dragPath) return;
      const col = e.target.closest('.kanban-col[data-kb-col]');
      if (col) {
        e.preventDefault();
        const targetStatus = col.dataset.kbCol;
        const p = dragPath;
        dragPath = null;
        saveDocProperty(p, 'status', targetStatus);
      }
    });
    area.addEventListener('dragend', () => {
      dragPath = null;
      area.querySelectorAll('.dragging, .drag-over').forEach((el) => el.classList.remove('dragging', 'drag-over'));
    });
  }

  return { loadAndRender, bindEvents };
})();
