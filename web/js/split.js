window.ObsSplit = (() => {
  const MAX_EXTRA_PANES = 4;
  let panes = []; // { id, path, mode: 'edit'|'preview', content, hash, dirty, saveTimer, widthPx }
  let seq = 0;

  function uid() {
    seq += 1;
    return `sp_${Date.now()}_${seq}`;
  }

  function buildExistingNotesSet() {
    const set = new Set();
    for (const n of window.ObsApp?.getNotesMetaList?.() || []) {
      set.add(n.path.replace(/\.md$/i, '').toLowerCase());
      set.add(n.title.toLowerCase());
      for (const a of n.aliases || []) set.add(a.toLowerCase());
    }
    return set;
  }

  function hostEl() {
    return document.getElementById('split-panes-host');
  }

  function updateLayoutState() {
    const hasSplit = panes.length > 0;
    document.body.classList.toggle('notes-split-active', hasSplit);
    const btn = document.getElementById('btn-split-note');
    if (btn) btn.classList.toggle('active', hasSplit);
    const row = document.getElementById('notes-panes-row');
    if (row) row.classList.toggle('has-splits', hasSplit);
  }

  function setPaneStatus(paneId, state) {
    const dot = document.querySelector(`[data-sp-status="${paneId}"]`);
    if (!dot) return;
    dot.classList.toggle('saving', state === 'saving');
    dot.classList.toggle('offline', state === 'offline');
    dot.title = state === 'saving' ? 'Сохранение...' : state === 'offline' ? 'Сохранено локально' : 'Сохранено';
  }

  async function savePane(pane, silent = true) {
    if (!pane || !pane.path) return;
    clearTimeout(pane.saveTimer);
    setPaneStatus(pane.id, 'saving');
    try {
      const saved = await window.ObsSync.apiFetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: pane.path,
          content: pane.content,
          base_hash: pane.hash || null
        })
      });
      pane.hash = saved.meta?.hash || pane.hash;
      pane.dirty = false;
      await window.ObsDB.putNote(saved);
      window.ObsApp?.indexDoc?.(saved);
      setPaneStatus(pane.id, 'saved');
      window.ObsApp?.refreshMetadataOnly?.();
      if (window.ObsEditor?.getCurrentDoc?.()?.meta?.path === pane.path && !window.ObsEditor?.isDirty?.()) {
        window.ObsEditor.loadDocument(saved);
      }
      if (!silent) window.ObsApp?.showToast('Сохранено');
    } catch (err) {
      if (err.isOffline) {
        const meta = window.ObsMarkdown.extractLocalMeta(pane.path, pane.content);
        meta.hash = pane.hash || null;
        const doc = { meta, content: pane.content, backlinks: [], outgoing_links: [] };
        pane.dirty = false;
        await window.ObsDB.putNote(doc);
        window.ObsApp?.indexDoc?.(doc);
        await window.ObsDB.queueNoteChange({
          path: pane.path,
          content: pane.content,
          deleted: false,
          base_hash: pane.hash || null,
          client_updated_at: Date.now()
        });
        await window.ObsSync.refreshPendingBadge?.();
        await window.ObsApp?.reloadFromCache?.(false, { skipActiveReload: true });
        if (window.ObsEditor?.getCurrentDoc?.()?.meta?.path === pane.path && !window.ObsEditor?.isDirty?.()) {
          window.ObsEditor.loadDocument(doc);
        }
        window.ObsGDrive?.scheduleAutoSync?.();
        setPaneStatus(pane.id, 'offline');
        if (!silent) window.ObsApp?.showToast('Сохранено локально');
      } else {
        setPaneStatus(pane.id, 'offline');
        window.ObsApp?.showToast(`Ошибка сохранения: ${err.message}`);
      }
    }
  }

  function schedulePaneSave(pane) {
    pane.dirty = true;
    setPaneStatus(pane.id, 'saving');
    clearTimeout(pane.saveTimer);
    pane.saveTimer = setTimeout(() => {
      if (pane.dirty) savePane(pane, true);
    }, 800);
  }

  function renderPreviewHtml(pane) {
    return window.ObsMarkdown.render(pane.content || '', buildExistingNotesSet(), {
      notesDocsMap: window.ObsApp?.getNotesDocsMap?.()
    });
  }

  function buildNoteOptions(selectedPath) {
    const list = window.ObsApp?.getNotesMetaList?.() || [];
    return list
      .map((n) => {
        const sel = n.path === selectedPath ? 'selected' : '';
        return `<option value="${window.ObsMarkdown.escHtml(n.path)}" ${sel}>${window.ObsMarkdown.escHtml(n.title)}</option>`;
      })
      .join('');
  }

  function render() {
    const host = hostEl();
    if (!host) return;
    if (panes.length === 0) {
      host.innerHTML = '';
      host.classList.add('hidden');
      updateLayoutState();
      return;
    }

    host.classList.remove('hidden');
    host.innerHTML = panes
      .map((p) => {
        const style = p.widthPx ? `style="flex:0 0 ${p.widthPx}px"` : '';
        return `
          <div class="split-resizer" data-sp-resizer="${p.id}" role="separator" aria-orientation="vertical" title="Изменить ширину панели"></div>
          <section class="split-pane" data-sp-id="${p.id}" ${style}>
            <div class="split-pane-hdr">
              <span class="sp-status-dot" data-sp-status="${p.id}" title="Сохранено"></span>
              <select class="sp-note-select" data-sp-select="${p.id}" aria-label="Выбор заметки">
                ${buildNoteOptions(p.path)}
              </select>
              <button type="button" class="icon-btn sp-btn" data-sp-mode="${p.id}" title="${p.mode === 'preview' ? 'Редактировать' : 'Режим чтения'}">
                ${window.ObsIcons.svg(p.mode === 'preview' ? 'code' : 'eye', 14)}
              </button>
              <button type="button" class="icon-btn sp-btn" data-sp-swap="${p.id}" title="Сделать основной заметкой">
                ${window.ObsIcons.svg('arrowLeft', 14)}
              </button>
              <button type="button" class="icon-btn sp-btn" data-sp-close="${p.id}" title="Закрыть панель">
                ${window.ObsIcons.svg('x', 14)}
              </button>
            </div>
            <div class="split-pane-body">
              <textarea class="sp-editor ${p.mode === 'preview' ? 'hidden' : ''}" data-sp-ta="${p.id}" spellcheck="true" placeholder="Начните писать...">${window.ObsMarkdown.escHtml(p.content || '')}</textarea>
              <div class="sp-preview pane-preview ${p.mode === 'edit' ? 'hidden' : ''}" data-sp-prev="${p.id}">${p.mode === 'preview' ? renderPreviewHtml(p) : ''}</div>
            </div>
          </section>`;
      })
      .join('');
    updateLayoutState();
  }

  async function loadNoteIntoPane(pane, path) {
    const doc = await window.ObsApp?.fetchNoteDoc?.(path);
    if (!doc) {
      window.ObsApp?.showToast(`Заметка не найдена: ${path}`);
      return false;
    }
    pane.path = doc.meta.path;
    pane.content = doc.content || '';
    pane.hash = doc.meta.hash || null;
    pane.dirty = false;
    return true;
  }

  function pickDefaultSplitPath() {
    const primary = window.ObsEditor?.getCurrentDoc?.()?.meta?.path || null;
    const openInSplit = new Set(panes.map((p) => p.path));
    const list = window.ObsApp?.getNotesMetaList?.() || [];
    const candidate =
      list.find((n) => n.path !== primary && !openInSplit.has(n.path)) ||
      list.find((n) => n.path !== primary) ||
      list[0];
    return candidate?.path || null;
  }

  async function openInSplit(path = null, { mode = 'preview' } = {}) {
    if (panes.length >= MAX_EXTRA_PANES) {
      window.ObsApp?.showToast(`Открыто максимум ${MAX_EXTRA_PANES + 1} заметок одновременно`);
      return;
    }
    const targetPath = path || pickDefaultSplitPath();
    if (!targetPath) {
      window.ObsApp?.showToast('Нет заметок для открытия в сплите');
      return;
    }
    const pane = { id: uid(), path: targetPath, mode, content: '', hash: null, dirty: false, saveTimer: null, widthPx: null };
    const ok = await loadNoteIntoPane(pane, targetPath);
    if (!ok) return;
    panes.push(pane);
    render();
    window.ObsApp?.switchView?.('notes');
  }

  function closePane(paneId) {
    const pane = panes.find((p) => p.id === paneId);
    if (pane?.dirty) savePane(pane, true);
    panes = panes.filter((p) => p.id !== paneId);
    render();
  }

  function handleNoteDeleted(path) {
    const next = panes.filter((p) => p.path !== path);
    if (next.length !== panes.length) {
      panes = next;
      render();
    }
  }

  function handleNoteRenamed(fromPath, toPath) {
    let changed = false;
    for (const p of panes) {
      if (p.path === fromPath) {
        p.path = toPath;
        changed = true;
      }
    }
    if (changed) render();
  }

  function refreshOptions() {
    if (panes.length === 0) return;
    document.querySelectorAll('[data-sp-select]').forEach((sel) => {
      const pid = sel.dataset.spSelect;
      const pane = panes.find((p) => p.id === pid);
      if (pane) sel.innerHTML = buildNoteOptions(pane.path);
    });
  }

  function bindDragSplit() {
    let dragPath = null;
    let dragKind = null;
    const row = document.getElementById('notes-panes-row');
    const overlay = document.getElementById('split-drop-overlay');
    const tabsBar = document.getElementById('tabs-bar');
    if (!row || !overlay) return;

    const clearDropUi = () => {
      overlay.classList.add('hidden');
      overlay.removeAttribute('data-drop-side');
      document.querySelectorAll('.tab-item.dragging-tab, .tab-item.drag-over-tab').forEach((el) => {
        el.classList.remove('dragging-tab', 'drag-over-tab');
      });
    };

    document.addEventListener('dragstart', (e) => {
      const tab = e.target.closest('.tab-item[data-tab-path]');
      const file = !tab ? e.target.closest('.tree-file[data-note-path]') : null;
      if (!tab && !file) return;
      if (window.innerWidth <= 860) return;
      dragKind = tab ? 'tab' : 'file';
      dragPath = tab ? tab.dataset.tabPath : file.dataset.notePath;
      e.dataTransfer.effectAllowed = 'copyMove';
      e.dataTransfer.setData('text/obsidian-path', dragPath);
      e.dataTransfer.setData('text/plain', dragPath);
      if (tab) tab.classList.add('dragging-tab');
    });

    document.addEventListener('dragend', () => {
      dragPath = null;
      dragKind = null;
      clearDropUi();
    });

    row.addEventListener('dragover', (e) => {
      const p = dragPath || e.dataTransfer?.types?.includes?.('text/obsidian-path');
      if (!p || window.innerWidth <= 860) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      const rect = row.getBoundingClientRect();
      const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
      overlay.setAttribute('data-drop-side', relX < 0.35 ? 'left' : 'right');
      overlay.classList.remove('hidden');
    });

    row.addEventListener('dragleave', (e) => {
      if (!row.contains(e.relatedTarget)) {
        overlay.classList.add('hidden');
        overlay.removeAttribute('data-drop-side');
      }
    });

    row.addEventListener('drop', async (e) => {
      const path = dragPath || e.dataTransfer?.getData?.('text/obsidian-path');
      if (!path || window.innerWidth <= 860) return;
      e.preventDefault();
      const side = overlay.getAttribute('data-drop-side') || 'right';
      dragPath = null;
      dragKind = null;
      clearDropUi();

      const primaryPath = window.ObsEditor?.getCurrentDoc?.()?.meta?.path || null;
      if (side === 'left' && primaryPath && primaryPath !== path) {
        await window.ObsApp?.openNote?.(path);
        await openInSplit(primaryPath);
      } else {
        await openInSplit(path);
      }
    });

    // Bonus: allow dragging a tab over another tab in #tabs-bar to reorder tabs
    tabsBar?.addEventListener('dragover', (e) => {
      if (dragKind !== 'tab' || !dragPath) return;
      const targetTab = e.target.closest('.tab-item[data-tab-path]');
      if (!targetTab || targetTab.dataset.tabPath === dragPath) return;
      e.preventDefault();
      tabsBar.querySelectorAll('.tab-item.drag-over-tab').forEach((el) => el.classList.remove('drag-over-tab'));
      targetTab.classList.add('drag-over-tab');
    });
    tabsBar?.addEventListener('drop', (e) => {
      if (dragKind !== 'tab' || !dragPath) return;
      const targetTab = e.target.closest('.tab-item[data-tab-path]');
      if (!targetTab || targetTab.dataset.tabPath === dragPath) return;
      e.preventDefault();
      window.ObsApp?.reorderTabs?.(dragPath, targetTab.dataset.tabPath);
      dragPath = null;
      dragKind = null;
      clearDropUi();
    });
  }

  function bindEvents() {
    bindDragSplit();
    const host = hostEl();
    if (!host) return;

    let dragState = null;
    host.addEventListener('pointerdown', (e) => {
      const handle = e.target.closest('[data-sp-resizer]');
      if (!handle || window.innerWidth <= 860) return;
      const pid = handle.dataset.spResizer;
      const paneEl = host.querySelector(`.split-pane[data-sp-id="${pid}"]`);
      const pane = panes.find((p) => p.id === pid);
      if (!paneEl || !pane) return;
      e.preventDefault();
      dragState = {
        pane,
        paneEl,
        startX: e.clientX,
        startW: paneEl.getBoundingClientRect().width
      };
      document.body.classList.add('resizing-sidebar');
      handle.setPointerCapture?.(e.pointerId);
    });
    window.addEventListener('pointermove', (e) => {
      if (!dragState) return;
      const delta = dragState.startX - e.clientX;
      const nextW = Math.max(240, Math.min(window.innerWidth * 0.65, Math.round(dragState.startW + delta)));
      dragState.pane.widthPx = nextW;
      dragState.paneEl.style.flex = `0 0 ${nextW}px`;
    });
    window.addEventListener('pointerup', () => {
      if (!dragState) return;
      dragState = null;
      document.body.classList.remove('resizing-sidebar');
    });

    host.addEventListener('change', async (e) => {
      const sel = e.target.closest('[data-sp-select]');
      if (!sel) return;
      const pane = panes.find((p) => p.id === sel.dataset.spSelect);
      if (!pane) return;
      if (pane.dirty) await savePane(pane, true);
      if (await loadNoteIntoPane(pane, sel.value)) render();
    });

    host.addEventListener('input', (e) => {
      const ta = e.target.closest('[data-sp-ta]');
      if (!ta) return;
      const pane = panes.find((p) => p.id === ta.dataset.spTa);
      if (!pane) return;
      pane.content = ta.value;
      schedulePaneSave(pane);
    });

    host.addEventListener('keydown', (e) => {
      const ta = e.target.closest('[data-sp-ta]');
      if (!ta) return;
      const pane = panes.find((p) => p.id === ta.dataset.spTa);
      if (!pane) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        savePane(pane, false);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        window.ObsBlocks?.applyToggleWrapOnTextarea?.(ta, '**');
        pane.content = ta.value;
        schedulePaneSave(pane);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        window.ObsBlocks?.applyToggleWrapOnTextarea?.(ta, '*');
        pane.content = ta.value;
        schedulePaneSave(pane);
      }
    });

    host.addEventListener('click', async (e) => {
      const closeBtn = e.target.closest('[data-sp-close]');
      if (closeBtn) {
        closePane(closeBtn.dataset.spClose);
        return;
      }
      const modeBtn = e.target.closest('[data-sp-mode]');
      if (modeBtn) {
        const pane = panes.find((p) => p.id === modeBtn.dataset.spMode);
        if (!pane) return;
        pane.mode = pane.mode === 'preview' ? 'edit' : 'preview';
        render();
        return;
      }
      const swapBtn = e.target.closest('[data-sp-swap]');
      if (swapBtn) {
        const pane = panes.find((p) => p.id === swapBtn.dataset.spSwap);
        if (!pane) return;
        if (pane.dirty) await savePane(pane, true);
        const prevPrimary = window.ObsEditor?.getCurrentDoc?.()?.meta?.path || null;
        await window.ObsApp?.openNote?.(pane.path);
        if (prevPrimary && prevPrimary !== pane.path) {
          if (await loadNoteIntoPane(pane, prevPrimary)) render();
        } else {
          closePane(pane.id);
        }
        return;
      }

      const prevEl = e.target.closest('[data-sp-prev]');
      if (!prevEl) return;
      const pane = panes.find((p) => p.id === prevEl.dataset.spPrev);
      if (!pane) return;

      const copyBtn = e.target.closest('.md-copy-btn');
      if (copyBtn) {
        const codeEl = copyBtn.closest('.md-code-block')?.querySelector('code');
        if (codeEl) {
          navigator.clipboard?.writeText(codeEl.textContent || '');
          copyBtn.textContent = 'Скопировано';
          setTimeout(() => { copyBtn.textContent = 'Копировать'; }, 1400);
        }
        return;
      }

      const cb = e.target.closest('input[type="checkbox"][data-task-line]');
      if (cb) {
        const lineIdx = Number(cb.dataset.taskLine);
        const lines = (pane.content || '').replace(/\r\n/g, '\n').split('\n');
        if (lines[lineIdx] !== undefined) {
          lines[lineIdx] = cb.checked
            ? lines[lineIdx].replace(/\[ \]/, '[x]')
            : lines[lineIdx].replace(/\[[xX]\]/, '[ ]');
          pane.content = lines.join('\n');
          savePane(pane, true);
          prevEl.innerHTML = renderPreviewHtml(pane);
        }
        return;
      }

      const wl = e.target.closest('a[data-wikilink]');
      if (wl) {
        e.preventDefault();
        const target = wl.dataset.wikilink.trim().replace(/\\/g, '/').replace(/\.md$/i, '');
        const lower = target.toLowerCase();
        const list = window.ObsApp?.getNotesMetaList?.() || [];
        const match =
          list.find((n) => n.path.replace(/\.md$/i, '').toLowerCase() === lower) ||
          list.find((n) => n.title.toLowerCase() === lower);
        if (match) {
          if (pane.dirty) await savePane(pane, true);
          if (await loadNoteIntoPane(pane, match.path)) render();
        } else {
          await window.ObsApp?.createOrOpenWikilink?.(wl.dataset.wikilink);
        }
        return;
      }

      const tg = e.target.closest('a[data-tag]');
      if (tg) {
        e.preventDefault();
        window.ObsApp?.searchByTag?.(tg.dataset.tag);
      }
    });
  }

  return {
    openInSplit,
    closePane,
    handleNoteDeleted,
    handleNoteRenamed,
    refreshOptions,
    getPaneCount: () => panes.length,
    bindEvents
  };
})();
