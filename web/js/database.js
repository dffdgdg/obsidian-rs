window.ObsDatabase = (() => {
  let viewMode = 'table'; // 'table' | 'kanban'
  let allDocs = [];
  let dragPath = null;
  let sortKey = 'title'; // 'title' | 'folder' | 'status' | 'date' | 'tasks' | 'words' | 'prop:<k>'
  let sortDir = 1; // 1 = asc, -1 = desc
  let extraProps = JSON.parse(localStorage.getItem('obs_db_extra_props') || '[]');
  let savedViews = JSON.parse(localStorage.getItem('obs_db_views') || '[]');

  const STATUSES = ['Без статуса', 'План', 'В работе', 'Готово'];
  const esc = (s) => (window.ObsMarkdown?.escHtml ? window.ObsMarkdown.escHtml(s ?? '') : String(s ?? ''));

  function getDocProp(doc, key) {
    const raw = doc.meta?.properties?.[key];
    if (Array.isArray(raw)) return raw.join(', ');
    return raw !== undefined && raw !== null ? String(raw).trim() : '';
  }

  function detectExtraProps() {
    const reserved = new Set(['status', 'date', 'tags', 'tag', 'aliases', 'alias']);
    const discovered = new Set(extraProps);
    for (const d of allDocs) {
      for (const k of Object.keys(d.meta?.properties || {})) {
        if (!reserved.has(k.toLowerCase())) discovered.add(k);
      }
    }
    return Array.from(discovered).slice(0, 6);
  }

  function saveViewsState() {
    localStorage.setItem('obs_db_views', JSON.stringify(savedViews));
  }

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

    const list = allDocs.filter((d) => {
      if (folder && d.meta.folder !== folder && !d.meta.folder.startsWith(`${folder}/`)) return false;
      if (tag && !(d.meta.tags || []).includes(tag)) return false;
      if (q && !d.meta.title.toLowerCase().includes(q) && !d.content.toLowerCase().includes(q)) return false;
      return true;
    });

    const keyVal = (d) => {
      if (sortKey === 'title') return d.meta.title.toLowerCase();
      if (sortKey === 'folder') return (d.meta.folder || '').toLowerCase();
      if (sortKey === 'status') return STATUSES.indexOf(getDocStatus(d));
      if (sortKey === 'date') return getDocDate(d) || '9999-99-99';
      if (sortKey === 'tasks') return d.meta.tasks_total > 0 ? d.meta.tasks_done / d.meta.tasks_total : -1;
      if (sortKey === 'words') return d.meta.word_count || 0;
      if (sortKey.startsWith('prop:')) return getDocProp(d, sortKey.slice(5)).toLowerCase();
      return d.meta.title.toLowerCase();
    };

    list.sort((a, b) => {
      const av = keyVal(a);
      const bv = keyVal(b);
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * sortDir;
      return String(av).localeCompare(String(bv), 'ru') * sortDir;
    });
    return list;
  }

  function exportCsv(docs, cols) {
    const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = ['Название', 'Папка', 'Статус', 'Дата', 'Теги', 'Задачи', 'Слова', ...cols];
    const rows = docs.map((d) => [
      d.meta.title,
      d.meta.folder || '/',
      getDocStatus(d),
      getDocDate(d),
      (d.meta.tags || []).map((t) => `#${t}`).join(' '),
      d.meta.tasks_total > 0 ? `${d.meta.tasks_done}/${d.meta.tasks_total}` : '',
      d.meta.word_count || 0,
      ...cols.map((k) => getDocProp(d, k))
    ]);
    const csv = '\uFEFF' + [header, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `obsidian-rs-database-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    window.ObsApp?.showToast('Таблица экспортирована в CSV');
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
    const customCols = detectExtraProps();
    const arrow = (k) => (sortKey === k ? (sortDir === 1 ? ' ▲' : ' ▼') : '');

    const viewsBar = `
      <div class="db-views-bar">
        <div class="db-views-pills">
          ${savedViews
            .map(
              (v, i) =>
                `<span class="db-view-pill"><button type="button" data-db-load-view="${i}">${esc(v.name)}</button><button type="button" class="chip-del" data-db-del-view="${i}" title="Удалить вид">×</button></span>`
            )
            .join('')}
        </div>
        <div class="db-views-actions">
          <button type="button" class="btn small" data-db-add-col="1">+ Свойство</button>
          <button type="button" class="btn small" data-db-save-view="1">Сохранить вид</button>
          <button type="button" class="btn small" data-db-export-csv="1">${window.ObsIcons.svg('download', 13)} CSV</button>
        </div>
      </div>`;

    if (viewMode === 'table') {
      const rowsHtml = docs
        .map((d) => {
          const st = getDocStatus(d);
          const dt = getDocDate(d);
          const tags = (d.meta.tags || []).map((t) => `<span class="inline-tag">#${esc(t)}</span>`).join(' ');
          const tasksStr = d.meta.tasks_total > 0 ? `${d.meta.tasks_done}/${d.meta.tasks_total}` : '—';
          const customTds = customCols
            .map(
              (k) =>
                `<td><input type="text" class="db-prop-inp" data-db-prop="${esc(d.meta.path)}|${esc(k)}" value="${esc(getDocProp(d, k))}" placeholder="—" /></td>`
            )
            .join('');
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
              <td class="muted">${d.meta.word_count || 0}</td>
              ${customTds}
            </tr>`;
        })
        .join('');

      const colCount = 7 + customCols.length;
      host.innerHTML = `
        ${viewsBar}
        <div class="db-table-wrap">
          <table class="db-table">
            <thead>
              <tr>
                <th class="sortable" data-db-sort="title">Заметка (${docs.length})${arrow('title')}</th>
                <th class="sortable" data-db-sort="folder">Папка${arrow('folder')}</th>
                <th class="sortable" data-db-sort="status">Статус${arrow('status')}</th>
                <th class="sortable" data-db-sort="date">Дата${arrow('date')}</th>
                <th>Теги</th>
                <th class="sortable" data-db-sort="tasks">Задачи${arrow('tasks')}</th>
                <th class="sortable" data-db-sort="words">Слов${arrow('words')}</th>
                ${customCols.map((k) => `<th class="sortable" data-db-sort="prop:${esc(k)}">${esc(k)}${arrow('prop:' + k)}</th>`).join('')}
              </tr>
            </thead>
            <tbody>${rowsHtml || `<tr><td colspan="${colCount}" class="muted" style="text-align:center;padding:24px;">Нет заметок по фильтру</td></tr>`}</tbody>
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

      host.innerHTML = `${viewsBar}<div class="kanban-board">${colsHtml}</div>`;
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
      const sortTh = e.target.closest('[data-db-sort]');
      if (sortTh) {
        const k = sortTh.dataset.dbSort;
        if (sortKey === k) sortDir *= -1;
        else { sortKey = k; sortDir = 1; }
        render();
        return;
      }
      if (e.target.closest('[data-db-add-col]')) {
        const key = (prompt('Имя нового YAML-свойства (например: priority, project, author):') || '').trim().replace(/[^A-Za-zА-Яа-яЁё0-9_-]/g, '');
        if (!key) return;
        if (!extraProps.includes(key)) {
          extraProps.push(key);
          localStorage.setItem('obs_db_extra_props', JSON.stringify(extraProps));
        }
        render();
        return;
      }
      if (e.target.closest('[data-db-save-view]')) {
        const name = (prompt('Название сохранённого вида:', 'Мой вид') || '').trim();
        if (!name) return;
        savedViews.push({
          name,
          mode: viewMode,
          q: document.getElementById('db-search-input')?.value || '',
          folder: document.getElementById('db-folder-filter')?.value || '',
          tag: document.getElementById('db-tag-filter')?.value || '',
          sortKey,
          sortDir
        });
        saveViewsState();
        render();
        window.ObsApp?.showToast(`Вид «${name}» сохранён`);
        return;
      }
      const loadViewBtn = e.target.closest('[data-db-load-view]');
      if (loadViewBtn) {
        const v = savedViews[Number(loadViewBtn.dataset.dbLoadView)];
        if (v) {
          viewMode = v.mode || 'table';
          sortKey = v.sortKey || 'title';
          sortDir = v.sortDir || 1;
          const qi = document.getElementById('db-search-input');
          const fi = document.getElementById('db-folder-filter');
          const ti = document.getElementById('db-tag-filter');
          if (qi) qi.value = v.q || '';
          if (fi) fi.value = v.folder || '';
          if (ti) ti.value = v.tag || '';
          document.querySelectorAll('[data-db-mode]').forEach((x) => x.classList.toggle('active', x.dataset.dbMode === viewMode));
          render();
        }
        return;
      }
      const delViewBtn = e.target.closest('[data-db-del-view]');
      if (delViewBtn) {
        savedViews.splice(Number(delViewBtn.dataset.dbDelView), 1);
        saveViewsState();
        render();
        return;
      }
      if (e.target.closest('[data-db-export-csv]')) {
        exportCsv(filteredDocs(), detectExtraProps());
        return;
      }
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
        return;
      }
      const propInp = e.target.closest('[data-db-prop]');
      if (propInp) {
        const sep = propInp.dataset.dbProp.indexOf('|');
        const path = propInp.dataset.dbProp.slice(0, sep);
        const key = propInp.dataset.dbProp.slice(sep + 1);
        saveDocProperty(path, key, propInp.value);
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
