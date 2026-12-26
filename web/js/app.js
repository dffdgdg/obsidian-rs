window.ObsApp = (() => {
  let notesMeta = [];
  let notesDocsMap = new Map();
  let tagsList = [];

  function indexDocIntoMap(d) {
    if (!d?.meta?.path) return;
    notesDocsMap.set(d.meta.path.replace(/\.md$/i, '').toLowerCase(), d);
    if (d.meta.title) notesDocsMap.set(d.meta.title.toLowerCase(), d);
    window.ObsSearch?.indexDoc?.(d);
  }
  let openTabs = [];
  let activeNotePath = null;
  let navHistory = [];
  let navIndex = -1;
  let collapsedFolders = new Set(JSON.parse(localStorage.getItem('obs_collapsed_folders') || '[]'));
  let fileSortMode = localStorage.getItem('obs_file_sort') || 'name-asc';
  const SORT_LABELS = {
    'name-asc': 'Имя (А → Я)',
    'name-desc': 'Имя (Я → А)',
    'updated-desc': 'Сначала новые',
    'updated-asc': 'Сначала старые'
  };
  let mobSbPanel = 'files';
  let emptyFolders = new Set(JSON.parse(localStorage.getItem('obs_empty_folders') || '[]'));
  const rawBookmarks = localStorage.getItem('obs_bookmarks');
  const initBookmarks = rawBookmarks !== null
    ? JSON.parse(rawBookmarks || '[]')
    : JSON.parse(localStorage.getItem('obs_pinned_notes') || '[]');
  let bookmarks = new Set(initBookmarks);
  if (rawBookmarks === null && initBookmarks.length > 0) {
    localStorage.setItem('obs_bookmarks', JSON.stringify(initBookmarks));
  }

  function saveEmptyFolders() {
    localStorage.setItem('obs_empty_folders', JSON.stringify(Array.from(emptyFolders)));
  }

  function saveBookmarks() {
    localStorage.setItem('obs_bookmarks', JSON.stringify(Array.from(bookmarks)));
  }

  function toggleBookmark(path) {
    if (!path || path === '__new_tab__') return;
    if (bookmarks.has(path)) bookmarks.delete(path);
    else bookmarks.add(path);
    saveBookmarks();
    renderBookmarksList();
  }

  function renderBookmarksList() {
    const listEl = document.getElementById('bookmarks-list');
    const curBtn = document.getElementById('btn-bookmark-current');
    if (curBtn) {
      const canBookmark = activeNotePath && activeNotePath !== '__new_tab__';
      curBtn.disabled = !canBookmark;
      curBtn.textContent = canBookmark && bookmarks.has(activeNotePath) ? 'Убрать текущую' : '+ Текущую';
    }
    if (!listEl) return;
    const valid = Array.from(bookmarks).filter((p) => notesMeta.some((m) => m.path === p));
    if (valid.length === 0) {
      listEl.innerHTML = '<div class="muted">Закладок пока нет. Откройте заметку и нажмите «+ Текущую».</div>';
      return;
    }
    listEl.innerHTML = valid
      .map((p) => {
        const meta = notesMeta.find((m) => m.path === p);
        const title = meta?.title || p.split('/').pop().replace(/\.md$/i, '');
        const activeCls = p === activeNotePath ? 'active' : '';
        return `
          <div class="bookmark-row ${activeCls}" data-bookmark-open="${window.ObsMarkdown.escHtml(p)}" title="${window.ObsMarkdown.escHtml(p)}">
            ${window.ObsIcons.svg('bookmark', 13)}
            <span class="tree-name">${window.ObsMarkdown.escHtml(title)}</span>
            <button type="button" class="bookmark-del-btn" data-bookmark-del="${window.ObsMarkdown.escHtml(p)}" title="Убрать из закладок" aria-label="Убрать из закладок">${window.ObsIcons.svg('x', 12)}</button>
          </div>`;
      })
      .join('');
  }

  function getAllKnownFolderPaths() {
    const set = new Set();
    for (const m of notesMeta) {
      const parts = m.path.split('/');
      let acc = '';
      for (let i = 0; i < parts.length - 1; i++) {
        acc = acc ? `${acc}/${parts[i]}` : parts[i];
        set.add(acc);
      }
    }
    for (const fp of emptyFolders) {
      const clean = String(fp || '').replace(/^\/+|\/+$/g, '');
      if (!clean) continue;
      const parts = clean.split('/');
      let acc = '';
      for (const seg of parts) {
        acc = acc ? `${acc}/${seg}` : seg;
        set.add(acc);
      }
    }
    return set;
  }

  function nextUntitledNotePath() {
    const existing = new Set(notesMeta.map((m) => m.path.toLowerCase()));
    if (!existing.has('без названия.md')) return 'Без названия.md';
    for (let i = 1; i < 1000; i++) {
      const candidate = `Без названия ${i}.md`;
      if (!existing.has(candidate.toLowerCase())) return candidate;
    }
    return `Без названия ${Date.now()}.md`;
  }

  function nextUntitledFolderPath() {
    const existing = new Set(Array.from(getAllKnownFolderPaths()).map((p) => p.toLowerCase()));
    if (!existing.has('новая папка')) return 'Новая папка';
    for (let i = 1; i < 1000; i++) {
      const candidate = `Новая папка ${i}`;
      if (!existing.has(candidate.toLowerCase())) return candidate;
    }
    return `Новая папка ${Date.now()}`;
  }

  function localYmd(d = new Date()) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function expandTemplateVars(text, title = '') {
    const now = new Date();
    const tom = new Date(now.getTime() + 86400000);
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const weekday = now.toLocaleDateString('ru-RU', { weekday: 'long' });
    const ov = window.ObsCalendar?.getTodayOverview?.();
    const freeFriends = (ov?.friendsFree || []).map((f) => f.name).join(', ') || '—';
    return String(text ?? '')
      .replace(/\{\{date\}\}/g, localYmd(now))
      .replace(/\{\{tomorrow\}\}/g, localYmd(tom))
      .replace(/\{\{time\}\}/g, timeStr)
      .replace(/\{\{weekday\}\}/g, weekday)
      .replace(/\{\{title\}\}/g, title || '')
      .replace(/\{\{free_friends\}\}/g, freeFriends);
  }

  function updateNavButtons() {
    const backBtn = document.getElementById('btn-nav-back');
    const fwdBtn = document.getElementById('btn-nav-forward');
    if (backBtn) backBtn.disabled = navIndex <= 0;
    if (fwdBtn) fwdBtn.disabled = navIndex < 0 || navIndex >= navHistory.length - 1;
  }

  function pushNavHistory(path) {
    if (!path) return;
    if (navHistory[navIndex] === path) {
      updateNavButtons();
      return;
    }
    navHistory = navHistory.slice(0, navIndex + 1);
    navHistory.push(path);
    if (navHistory.length > 60) navHistory.shift();
    navIndex = navHistory.length - 1;
    updateNavButtons();
  }

  function showToast(msg) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

  const VIEW_TITLES = {
    today: 'Сегодня',
    notes: 'Заметки',
    calendar: 'Календарь',
    database: 'База и Канбан',
    graph: 'Граф связей',
    canvas: 'Холст',
    sync: 'Настройки'
  };
  let lastNonSettingsView = 'notes';

  function getSettingsTabTitle(tabName) {
    const btn = document.querySelector(`.settings-nav-item[data-set-tab="${tabName}"]`);
    return btn?.querySelector('.set-nav-lbl')?.textContent?.trim() || 'Настройки';
  }

  function setSettingsMobPage(page, tabName) {
    const modal = document.getElementById('view-sync');
    const titleEl = document.getElementById('settings-mob-title');
    if (!modal) return;
    modal.dataset.mobPage = page;
    if (titleEl) {
      titleEl.textContent = page === 'detail' ? getSettingsTabTitle(tabName || localStorage.getItem('obs_settings_tab') || 'general') : 'Настройки';
    }
    if (page === 'detail') {
      const content = modal.querySelector('.settings-content');
      if (content) content.scrollTop = 0;
    }
  }

  function openSettingsTab(tabName = 'general') {
    document.querySelectorAll('.settings-nav-item[data-set-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.setTab === tabName);
    });
    document.querySelectorAll('.settings-pane[data-set-pane]').forEach((p) => {
      p.classList.toggle('active', p.dataset.setPane === tabName);
    });
    localStorage.setItem('obs_settings_tab', tabName);
    const modal = document.getElementById('view-sync');
    if (modal?.dataset.mobPage === 'detail') {
      const titleEl = document.getElementById('settings-mob-title');
      if (titleEl) titleEl.textContent = getSettingsTabTitle(tabName);
    }
  }

  function closeMobInspPopovers() {
    document.getElementById('mob-insp-switcher-menu')?.classList.add('hidden');
    document.getElementById('mob-insp-more-menu')?.classList.add('hidden');
    document.getElementById('mob-insp-scrim')?.classList.add('hidden');
    document.getElementById('btn-mob-insp-switcher')?.setAttribute('aria-expanded', 'false');
    document.getElementById('btn-mob-insp-more')?.setAttribute('aria-expanded', 'false');
  }

  function closeMobileOverlays() {
    closeMobInspPopovers();
    document.getElementById('mobile-fab-menu')?.classList.add('hidden');
    document.getElementById('mobile-tabs-sheet')?.classList.add('hidden');
    document.getElementById('mobile-sheet-backdrop')?.classList.add('hidden');
    document.getElementById('mobile-note-menu')?.classList.add('hidden');
    document.getElementById('inspector-panel')?.classList.remove('mobile-show');
  }

  function closeSettingsModal() {
    document.getElementById('view-sync')?.classList.add('hidden');
  }

  function openSettingsModal(initialMobPage = 'index') {
    closeMobileOverlays();
    document.getElementById('vault-sidebar')?.classList.remove('open');
    document.getElementById('sidebar-backdrop')?.classList.add('hidden');
    const modal = document.getElementById('view-sync');
    modal?.classList.remove('hidden');
    const searchEl = document.getElementById('settings-search-input');
    if (searchEl && searchEl.value) {
      searchEl.value = '';
      searchEl.dispatchEvent(new Event('input'));
    }
    setSettingsMobPage(initialMobPage, localStorage.getItem('obs_settings_tab') || 'general');
    const themeSel = document.getElementById('set-theme-select');
    if (themeSel) themeSel.value = document.documentElement.getAttribute('data-theme') || 'dark';
    const zenCb = document.getElementById('set-zen-toggle');
    if (zenCb) zenCb.checked = document.body.classList.contains('zen-mode');
    const modeSel = document.getElementById('set-editor-mode');
    if (modeSel) modeSel.value = window.ObsEditor?.getMode?.() || 'notion';
    window.ObsSync.initSyncView();
  }

  function switchView(viewName) {
    if (viewName === 'sync') {
      openSettingsModal();
      return;
    }
    closeSettingsModal();
    lastNonSettingsView = viewName;
    document.body.dataset.view = viewName;
    closeMobileOverlays();
    document.getElementById('sidebar-backdrop')?.classList.add('hidden');
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    document.getElementById(`view-${viewName}`)?.classList.add('active');

    document.querySelectorAll('.nav-item[data-view], .mob-nav-btn[data-view]').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === viewName);
    });

    const mobTitle = document.getElementById('mobile-header-title');
    if (mobTitle) {
      mobTitle.textContent =
        viewName === 'notes'
          ? window.ObsEditor?.getCurrentDoc?.()?.meta?.title || VIEW_TITLES.notes
          : VIEW_TITLES[viewName] || 'Tempo';
    }

    if (viewName === 'today') window.ObsToday?.refresh?.();
    if (viewName === 'canvas') window.ObsCanvas?.refresh?.();
    if (viewName === 'graph') window.ObsGraph.loadAndRender();
    if (viewName === 'database') window.ObsDatabase.loadAndRender();
    if (viewName === 'calendar') window.ObsCalendar.refreshData();
  }

  function closeMobSbPopovers() {
    document.getElementById('mob-sb-switcher-menu')?.classList.add('hidden');
    document.getElementById('mob-sb-more-menu')?.classList.add('hidden');
    document.getElementById('mob-sb-vault-menu')?.classList.add('hidden');
    document.getElementById('mob-sb-scrim')?.classList.add('hidden');
    document.getElementById('btn-mob-sb-switcher')?.setAttribute('aria-expanded', 'false');
    document.getElementById('btn-mob-sb-more')?.setAttribute('aria-expanded', 'false');
    document.getElementById('btn-mob-sb-vault')?.setAttribute('aria-expanded', 'false');
  }

  function closeMobileSidebar() {
    closeMobSbPopovers();
    closeMobInspPopovers();
    document.getElementById('app-ribbon')?.classList.remove('open');
    document.getElementById('vault-sidebar')?.classList.remove('open');
    document.getElementById('inspector-panel')?.classList.remove('mobile-show');
    document.getElementById('sidebar-backdrop')?.classList.add('hidden');
  }

  function openMobileSidebar() {
    closeMobileOverlays();
    closeMobSbPopovers();
    document.getElementById('app-ribbon')?.classList.add('open');
    document.getElementById('vault-sidebar')?.classList.add('open');
    document.getElementById('sidebar-backdrop')?.classList.remove('hidden');
    syncMobSbUi();
  }

  function syncMobSbUi() {
    const metaMap = {
      files: { ico: 'folder', lbl: 'Файлы' },
      search: { ico: 'search', lbl: 'Поиск' },
      tags: { ico: 'hash', lbl: 'Теги' },
      now: { ico: 'clock', lbl: 'Свободны' },
      bookmarks: { ico: 'bookmark', lbl: 'Закладки' }
    };
    const info = metaMap[mobSbPanel] || metaMap.files;
    const icoEl = document.getElementById('mob-sb-cur-ico');
    const lblEl = document.getElementById('mob-sb-cur-lbl');
    if (icoEl) icoEl.innerHTML = window.ObsIcons.svg(info.ico, 18);
    if (lblEl) lblEl.textContent = info.lbl;
    document.querySelectorAll('#mob-sb-switcher-menu .mob-sb-chip[data-mob-panel]').forEach((b) => {
      b.classList.toggle('active', b.dataset.mobPanel === mobSbPanel);
    });
    const curView = document.body.dataset.view || 'notes';
    document.querySelectorAll('#mob-sb-switcher-menu .mob-sb-view-chip[data-mob-view]').forEach((b) => {
      b.classList.toggle('active', b.dataset.mobView === curView);
    });
    document.querySelectorAll('#mob-sb-more-menu .mob-sb-sort-item[data-mob-sort]').forEach((b) => {
      b.classList.toggle('active', b.dataset.mobSort === fileSortMode);
    });
  }

  function setMobSbPanel(panelName) {
    mobSbPanel = panelName;
    const sb = document.getElementById('vault-sidebar');
    document.querySelectorAll('.side-panel').forEach((p) => p.classList.remove('active'));
    document.querySelectorAll('.subtab-btn').forEach((x) => x.classList.remove('active'));
    document.getElementById('btn-bookmarks-toggle')?.classList.remove('active');
    if (panelName === 'search') {
      sb?.classList.add('is-search-mode');
      document.getElementById('side-panel-files')?.classList.add('active');
      document.querySelector('.subtab-btn[data-side-tab="files"]')?.classList.add('active');
      const inp = document.getElementById('sidebar-search-input');
      if (inp) {
        runSidebarSearch(inp.value);
        setTimeout(() => inp.focus(), 60);
      }
    } else if (panelName === 'bookmarks') {
      sb?.classList.remove('is-search-mode');
      document.getElementById('btn-bookmarks-toggle')?.classList.add('active');
      document.getElementById('side-panel-bookmarks')?.classList.add('active');
      renderBookmarksList();
    } else {
      sb?.classList.remove('is-search-mode');
      document.getElementById(`side-panel-${panelName}`)?.classList.add('active');
      document.querySelector(`.subtab-btn[data-side-tab="${panelName}"]`)?.classList.add('active');
      if (panelName === 'files') {
        const inp = document.getElementById('sidebar-search-input');
        if (inp) runSidebarSearch(inp.value);
      }
    }
    syncMobSbUi();
  }

  async function reloadAll() {
    try {
      const [allDocs, tags] = await Promise.all([
        window.ObsSync.apiFetch('/api/notes/all'),
        window.ObsSync.apiFetch('/api/tags')
      ]);
      await window.ObsDB.replaceAllNotes(allDocs);
      notesDocsMap = new Map();
      for (const d of allDocs) indexDocIntoMap(d);
      window.ObsSearch?.rebuild?.(allDocs);
      notesMeta = allDocs.map((d) => d.meta);
      tagsList = tags;
      renderTreeFromMeta();
      renderTagsList();

      if (!activeNotePath && notesMeta.length > 0) {
        const welcome = notesMeta.find((n) => n.path === 'Добро пожаловать.md') || notesMeta[0];
        await openNote(welcome.path);
      } else if (activeNotePath) {
        const found = allDocs.find((d) => d.meta.path === activeNotePath);
        if (found) window.ObsEditor.loadDocument(found);
      }
    } catch {
      await reloadFromCache(true);
    }
    await window.ObsCalendar.refreshData();
    await window.ObsSync.refreshPendingBadge();
  }

  async function reloadFromCache(openInitial = true, { skipActiveReload = false } = {}) {
    const cached = await window.ObsDB.getAllNotes();
    notesDocsMap = new Map();
    for (const d of cached) indexDocIntoMap(d);
    window.ObsSearch?.rebuild?.(cached);
    notesMeta = cached.map((c) => c.meta);
    const tagMap = new Map();
    for (const m of notesMeta) {
      for (const t of m.tags || []) tagMap.set(t, (tagMap.get(t) || 0) + 1);
    }
    tagsList = Array.from(tagMap.entries()).map(([tag, count]) => ({ tag, count }));
    renderTreeFromMeta();
    renderTagsList();
    window.ObsSplit?.refreshOptions?.();
    if (openInitial && !activeNotePath && notesMeta.length > 0) {
      const welcome = notesMeta.find((n) => n.path === 'Добро пожаловать.md') || notesMeta[0];
      await openNote(welcome.path);
    } else if (activeNotePath) {
      const found = cached.find((c) => c.meta.path === activeNotePath);
      if (found) {
        const curContent = window.ObsEditor?.getCurrentContent?.();
        const busyEditing =
          skipActiveReload ||
          window.ObsEditor?.isDirty?.() ||
          window.ObsBlocks?.isMenuOpen?.() ||
          (curContent !== null && curContent === found.content);
        if (!busyEditing) {
          window.ObsEditor.loadDocument(found);
        }
      } else {
        openTabs = openTabs.filter((t) => t !== activeNotePath);
        activeNotePath = openTabs[openTabs.length - 1] || null;
        renderTabs();
        if (activeNotePath) await openNote(activeNotePath);
        else window.ObsEditor.loadDocument(null);
      }
    }
  }

  async function refreshMetadataOnly() {
    try {
      const [meta, tags] = await Promise.all([
        window.ObsSync.apiFetch('/api/notes'),
        window.ObsSync.apiFetch('/api/tags')
      ]);
      notesMeta = meta;
      tagsList = tags;
      renderTreeFromMeta();
      renderTagsList();
    } catch {}
  }

  function buildTreeObject(metaList) {
    const root = { name: 'Vault', path: '', is_dir: true, dirs: new Map(), files: [] };
    const ensureDir = (folderPath) => {
      const parts = String(folderPath || '').split('/').filter(Boolean);
      let curr = root;
      let acc = '';
      for (const seg of parts) {
        acc = acc ? `${acc}/${seg}` : seg;
        if (!curr.dirs.has(seg)) {
          curr.dirs.set(seg, { name: seg, path: acc, is_dir: true, dirs: new Map(), files: [] });
        }
        curr = curr.dirs.get(seg);
      }
      return curr;
    };
    for (const fp of emptyFolders) {
      ensureDir(fp);
    }
    for (const m of metaList) {
      const parts = m.path.split('/');
      const dirPath = parts.slice(0, -1).join('/');
      const curr = dirPath ? ensureDir(dirPath) : root;
      const rawTs = m.updated_at ?? m.client_updated_at ?? m.modified ?? 0;
      const updatedAt = typeof rawTs === 'number' ? rawTs : (Date.parse(rawTs) || 0);
      curr.files.push({ name: parts[parts.length - 1], path: m.path, title: m.title, updatedAt });
    }
    return root;
  }

  function renderTreeFromMeta() {
    const container = document.getElementById('file-tree');
    if (!container) return;
    const tree = buildTreeObject(notesMeta);

    const renderFileRow = (f) => {
      const activeCls = f.path === activeNotePath ? 'active' : '';
      return `
        <div class="tree-file ${activeCls}" data-note-path="${window.ObsMarkdown.escHtml(f.path)}" draggable="true" title="Перетащите на папку, чтобы переместить, или в редактор для сплита">
          ${window.ObsIcons.svg('fileText', 14)}
          <span class="tree-name">${window.ObsMarkdown.escHtml(f.title)}</span>
        </div>
      `;
    };

    const renderNode = (node) => {
      const parts = [];
      const cmpDir = (a, b) =>
        fileSortMode === 'name-desc'
          ? b.name.localeCompare(a.name, 'ru')
          : a.name.localeCompare(b.name, 'ru');
      const sortedDirs = Array.from(node.dirs.values()).sort(cmpDir);
      for (const d of sortedDirs) {
        const isCollapsed = collapsedFolders.has(d.path);
        const isEmpty = d.dirs.size === 0 && d.files.length === 0;
        const delBtn = isEmpty
          ? `<button type="button" class="tree-folder-del-btn" data-del-folder="${window.ObsMarkdown.escHtml(d.path)}" title="Удалить пустую папку" aria-label="Удалить пустую папку">${window.ObsIcons.svg('x', 12)}</button>`
          : '';
        parts.push(`
          <div class="tree-folder">
            <div class="tree-folder-hdr" data-folder-path="${window.ObsMarkdown.escHtml(d.path)}">
              ${window.ObsIcons.svg(isCollapsed ? 'chevronRight' : 'chevronDown', 13)}
              ${window.ObsIcons.svg(isCollapsed ? 'folder' : 'folderOpen', 14)}
              <span class="tree-name">${window.ObsMarkdown.escHtml(d.name)}</span>
              ${delBtn}
            </div>
            <div class="tree-children ${isCollapsed ? 'collapsed' : ''}">
              ${renderNode(d)}
            </div>
          </div>
        `);
      }
      const cmpFile = (a, b) => {
        if (fileSortMode === 'name-desc') return b.name.localeCompare(a.name, 'ru');
        if (fileSortMode === 'updated-desc') return (b.updatedAt - a.updatedAt) || a.name.localeCompare(b.name, 'ru');
        if (fileSortMode === 'updated-asc') return (a.updatedAt - b.updatedAt) || a.name.localeCompare(b.name, 'ru');
        return a.name.localeCompare(b.name, 'ru');
      };
      const sortedFiles = [...node.files].sort(cmpFile);
      for (const f of sortedFiles) parts.push(renderFileRow(f));
      return parts.join('');
    };

    container.innerHTML = renderNode(tree) || '<div class="muted">Нет заметок</div>';
    renderBookmarksList();
  }

  function renderTagsList() {
    const box = document.getElementById('tags-list');
    if (!box) return;
    if (tagsList.length === 0) {
      box.innerHTML = '<div class="muted">Теги появятся, когда вы добавите #тег в заметку.</div>';
      return;
    }
    box.innerHTML = tagsList
      .map((t) => `<span class="tag-chip" data-tag-filter="${t.tag}">#${t.tag} <small>${t.count}</small></span>`)
      .join('');
  }

  const NEW_TAB_PATH = '__new_tab__';

  function openNewTabScreen() {
    if (!openTabs.includes(NEW_TAB_PATH)) openTabs.push(NEW_TAB_PATH);
    activeNotePath = NEW_TAB_PATH;
    document.getElementById('new-tab-screen')?.classList.remove('hidden');
    document.getElementById('note-workspace')?.classList.add('hidden');
    document.getElementById('note-empty-state')?.classList.add('hidden');
    renderTabs();
    renderTreeFromMeta();
    closeMobileSidebar();
    window.ObsToday?.renderNewTabSummary?.();
  }

  function renderTabs() {
    const bar = document.getElementById('tabs-bar');
    if (bar) {
      const tabsHtml = openTabs
        .map((path) => {
          const isNew = path === NEW_TAB_PATH;
          const title = isNew ? 'Новая вкладка' : path.split('/').pop().replace(/\.md$/i, '');
          const activeCls = path === activeNotePath ? 'active' : '';
          return `
            <div class="tab-item ${activeCls}" data-tab-path="${path}" draggable="${isNew ? 'false' : 'true'}" title="${isNew ? 'Новая вкладка' : 'Перетащите вкладку на редактор, чтобы открыть рядом'}">
              ${window.ObsIcons.svg(isNew ? 'plus' : 'fileText', 12)}
              <span class="tab-title">${window.ObsMarkdown.escHtml(title)}</span>
              <button class="tab-close" data-close-tab="${path}" title="Закрыть">${window.ObsIcons.svg('x', 12)}</button>
            </div>`;
        })
        .join('');
      bar.innerHTML = `${tabsHtml}<button type="button" class="tab-add-btn" id="btn-tab-new" title="Новая вкладка">${window.ObsIcons.svg('plus', 14)}</button>`;
    }
    const badge = document.getElementById('mobile-tabs-count');
    if (badge) badge.textContent = String(openTabs.filter((t) => t !== NEW_TAB_PATH).length);
    const sheetList = document.getElementById('mobile-tabs-sheet-list');
    if (sheetList) {
      const realTabs = openTabs.filter((t) => t !== NEW_TAB_PATH);
      if (realTabs.length === 0) {
        sheetList.innerHTML = '<div class="muted" style="padding:12px;">Нет открытых вкладок</div>';
      } else {
        sheetList.innerHTML = realTabs
          .map((path) => {
            const title = path.split('/').pop().replace(/\.md$/i, '');
            const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
            const activeCls = path === activeNotePath ? 'active' : '';
            return `
              <div class="mobile-tab-row ${activeCls}" data-mob-tab-path="${window.ObsMarkdown.escHtml(path)}">
                ${window.ObsIcons.svg('fileText', 16)}
                <div class="mobile-tab-meta">
                  <div class="mobile-tab-title">${window.ObsMarkdown.escHtml(title)}</div>
                  ${folder ? `<div class="mobile-tab-sub">${window.ObsMarkdown.escHtml(folder)}</div>` : ''}
                </div>
                <button type="button" class="icon-btn" data-mob-close-tab="${window.ObsMarkdown.escHtml(path)}" aria-label="Закрыть">${window.ObsIcons.svg('x', 16)}</button>
              </div>`;
          })
          .join('');
      }
    }
  }

  async function fetchNoteDoc(path) {
    try {
      const doc = await window.ObsSync.apiFetch(`/api/notes/item?path=${encodeURIComponent(path)}`);
      await window.ObsDB.putNote(doc);
      indexDocIntoMap(doc);
      return doc;
    } catch {
      const cached = await window.ObsDB.getNote(path);
      if (cached) indexDocIntoMap(cached);
      return cached;
    }
  }

  async function openNote(path, { skipHistory = false } = {}) {
    if (path === NEW_TAB_PATH) {
      openNewTabScreen();
      return;
    }
    const doc = await fetchNoteDoc(path);
    if (!doc) {
      showToast(`Заметка не найдена: ${path}`);
      return;
    }
    const prevActive = activeNotePath;
    activeNotePath = doc.meta.path;
    document.getElementById('new-tab-screen')?.classList.add('hidden');
    if (!openTabs.includes(activeNotePath)) {
      const ntIdx = prevActive === NEW_TAB_PATH ? openTabs.indexOf(NEW_TAB_PATH) : -1;
      if (ntIdx !== -1) openTabs[ntIdx] = activeNotePath;
      else openTabs.push(activeNotePath);
    } else if (prevActive === NEW_TAB_PATH) {
      openTabs = openTabs.filter((t) => t !== NEW_TAB_PATH);
    }
    if (!skipHistory) pushNavHistory(activeNotePath);
    else updateNavButtons();
    renderTabs();
    renderTreeFromMeta();
    window.ObsEditor.loadDocument(doc);
    closeMobileSidebar();
  }

  async function createAndOpenNote(path, content) {
    const cleanPath = path.toLowerCase().endsWith('.md') ? path : `${path}.md`;
    try {
      const saved = await window.ObsSync.apiFetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: cleanPath, content })
      });
      await window.ObsDB.putNote(saved);
      await refreshMetadataOnly();
      await openNote(saved.meta.path);
    } catch (err) {
      if (err.isOffline) {
        const doc = {
          meta: window.ObsMarkdown.extractLocalMeta(cleanPath, content),
          content,
          backlinks: [],
          outgoing_links: []
        };
        await window.ObsDB.putNote(doc);
        await window.ObsDB.queueNoteChange({
          path: cleanPath,
          content,
          deleted: false,
          base_hash: null,
          client_updated_at: Date.now()
        });
        await window.ObsSync.refreshPendingBadge();
        await reloadFromCache(false);
        await openNote(cleanPath);
        window.ObsGDrive?.scheduleAutoSync?.();
      } else {
        showToast(`Ошибка: ${err.message}`);
      }
    }
  }

  async function createOrOpenWikilink(target) {
    const clean = target.trim().replace(/\\/g, '/').replace(/\.md$/i, '');
    const lower = clean.toLowerCase();
    const match =
      notesMeta.find((n) => n.path.replace(/\.md$/i, '').toLowerCase() === lower) ||
      notesMeta.find((n) => n.title.toLowerCase() === lower) ||
      notesMeta.find((n) => (n.aliases || []).some((a) => a.toLowerCase() === lower));
    if (match) {
      await openNote(match.path);
    } else {
      const path = `${clean}.md`;
      await createAndOpenNote(path, `# ${clean.split('/').pop()}\n\n`);
    }
  }

  async function openDailyNote() {
    const today = localYmd(new Date());
    try {
      const doc = await window.ObsSync.apiFetch('/api/notes/daily', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: today })
      });
      await window.ObsDB.putNote(doc);
      await refreshMetadataOnly();
      await openNote(doc.meta.path);
      switchView('notes');
    } catch {
      const dailyPath = `Daily/${today}.md`;
      const existing = (await window.ObsDB.getNote(dailyPath)) || (await fetchNoteDoc(dailyPath));
      if (existing) {
        await openNote(dailyPath);
      } else {
        const dailyTpl = notesMeta.find((n) => /^Templates\/Daily\.md$/i.test(n.path));
        const tplDoc = dailyTpl ? await fetchNoteDoc(dailyTpl.path) : null;
        const raw = tplDoc?.content || [
          '---',
          'tags: [daily]',
          'date: {{date}}',
          '---',
          '',
          '# {{date}} — {{weekday}}',
          '',
          'Свободны сегодня: {{free_friends}}',
          '',
          '## Задачи',
          '- [ ] ',
          '',
          '## Заметки',
          ''
        ].join('\n');
        await createAndOpenNote(dailyPath, expandTemplateVars(raw, today));
      }
      switchView('notes');
    }
  }

  async function deleteNote(path) {
    let localSnap = null;
    try {
      await window.ObsSync.apiFetch(`/api/notes/item?path=${encodeURIComponent(path)}`, { method: 'DELETE' });
      await window.ObsDB.deleteNote(path);
    } catch (err) {
      if (err.isOffline) {
        localSnap = await window.ObsDB.getNote(path);
        if (localSnap) {
          const trash = (await window.ObsDB.getMeta('local_trash', [])) || [];
          trash.unshift({
            id: `ltr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            original_path: path,
            deleted_at: Date.now(),
            preview: (localSnap.content || '').slice(0, 120),
            content: localSnap.content || ''
          });
          await window.ObsDB.setMeta('local_trash', trash.slice(0, 50));
        }
        await window.ObsDB.deleteNote(path);
        await window.ObsDB.queueNoteChange({
          path,
          content: null,
          deleted: true,
          base_hash: null,
          client_updated_at: Date.now()
        });
        await window.ObsSync.refreshPendingBadge();
        window.ObsGDrive?.scheduleAutoSync?.();
      } else {
        showToast(`Ошибка удаления: ${err.message}`);
        return;
      }
    }

    openTabs = openTabs.filter((t) => t !== path);
    navHistory = navHistory.filter((t) => t !== path);
    if (bookmarks.delete(path)) saveBookmarks();
    window.ObsSplit?.handleNoteDeleted?.(path);
    if (navIndex >= navHistory.length) navIndex = navHistory.length - 1;
    updateNavButtons();
    if (activeNotePath === path) {
      activeNotePath = openTabs[openTabs.length - 1] || null;
    }
    await reloadFromCache(false);
    if (activeNotePath) await openNote(activeNotePath);
    else window.ObsEditor.loadDocument(null);
    renderTabs();
  }

  async function renameNote(fromPath, toPath) {
    try {
      const doc = await window.ObsSync.apiFetch('/api/notes/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: fromPath, to: toPath, update_links: true })
      });
      openTabs = openTabs.map((t) => (t === fromPath ? doc.meta.path : t));
      navHistory = navHistory.map((t) => (t === fromPath ? doc.meta.path : t));
      if (bookmarks.delete(fromPath)) {
        bookmarks.add(doc.meta.path);
        saveBookmarks();
      }
      window.ObsSplit?.handleNoteRenamed?.(fromPath, doc.meta.path);
      activeNotePath = doc.meta.path;
      await reloadAll();
      await openNote(doc.meta.path);
      showToast('Заметка переименована (ссылки обновлены)');
    } catch (err) {
      if (err.isOffline) {
        const cleanTo = toPath.toLowerCase().endsWith('.md') ? toPath : `${toPath}.md`;
        const oldDoc = await window.ObsDB.getNote(fromPath);
        if (!oldDoc) return;
        const oldStem = fromPath.replace(/\.md$/i, '').split('/').pop();
        const newStem = cleanTo.replace(/\.md$/i, '').split('/').pop();

        // Update [[oldStem]] links across cached notes
        if (oldStem && newStem && oldStem.toLowerCase() !== newStem.toLowerCase()) {
          const allNotes = await window.ObsDB.getAllNotes();
          const escaped = oldStem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const re = new RegExp(`\\[\\[${escaped}((?:[|#][^\\]\\n]*)?)\\]\\]`, 'gi');
          for (const n of allNotes) {
            if (n.path === fromPath) continue;
            const nextContent = (n.content || '').replace(re, `[[${newStem}$1]]`);
            if (nextContent !== n.content) {
              const updatedMeta = window.ObsMarkdown.extractLocalMeta(n.path, nextContent);
              updatedMeta.hash = n.meta?.hash || null;
              await window.ObsDB.putNote({ ...n, meta: updatedMeta, content: nextContent });
              await window.ObsDB.queueNoteChange({
                path: n.path,
                content: nextContent,
                deleted: false,
                base_hash: n.meta?.hash || null,
                client_updated_at: Date.now()
              });
            }
          }
        }

        const newMeta = window.ObsMarkdown.extractLocalMeta(cleanTo, oldDoc.content);
        await window.ObsDB.deleteNote(fromPath);
        await window.ObsDB.queueNoteChange({
          path: fromPath,
          content: null,
          deleted: true,
          base_hash: oldDoc.meta?.hash || null,
          client_updated_at: Date.now()
        });
        await window.ObsDB.putNote({
          meta: newMeta,
          content: oldDoc.content,
          backlinks: [],
          outgoing_links: []
        });
        await window.ObsDB.queueNoteChange({
          path: cleanTo,
          content: oldDoc.content,
          deleted: false,
          base_hash: null,
          client_updated_at: Date.now()
        });
        await window.ObsSync.refreshPendingBadge();
        openTabs = openTabs.map((t) => (t === fromPath ? cleanTo : t));
        navHistory = navHistory.map((t) => (t === fromPath ? cleanTo : t));
        if (bookmarks.delete(fromPath)) {
          bookmarks.add(cleanTo);
          saveBookmarks();
        }
        window.ObsSplit?.handleNoteRenamed?.(fromPath, cleanTo);
        activeNotePath = cleanTo;
        await reloadFromCache(false);
        await openNote(cleanTo);
        window.ObsGDrive?.scheduleAutoSync?.();
        showToast('Заметка переименована (ссылки обновлены)');
      } else {
        showToast(`Ошибка переименования: ${err.message}`);
      }
    }
  }

  async function runSidebarSearch(query, tagFilter = null) {
    const box = document.getElementById('search-results-box');
    if (!box) return;
    if (!query.trim() && !tagFilter) {
      if (document.getElementById('vault-sidebar')?.classList.contains('is-search-mode')) {
        box.classList.remove('hidden');
        box.innerHTML = '<div class="muted" style="padding:10px 4px;">Введите запрос для поиска…</div>';
      } else {
        box.classList.add('hidden');
        box.innerHTML = '';
      }
      return;
    }

    let hits = [];
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set('q', query.trim());
      if (tagFilter) params.set('tag', tagFilter);
      hits = await window.ObsSync.apiFetch(`/api/search?${params.toString()}`);
    } catch {
      if (window.ObsSearch && window.ObsSearch.size() > 0) {
        hits = window.ObsSearch.search(query, { tag: tagFilter, limit: 30 });
      } else {
        const q = query.trim().toLowerCase();
        const cached = await window.ObsDB.getAllNotes();
        hits = cached
          .filter((n) => {
            if (tagFilter && !(n.meta.tags || []).includes(tagFilter)) return false;
            if (!q) return true;
            return n.meta.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q);
          })
          .slice(0, 30)
          .map((n) => ({ path: n.path, title: n.meta.title, snippet: n.content.slice(0, 100) }));
      }
    }

    box.classList.remove('hidden');
    box.innerHTML =
      hits.length === 0
        ? '<div class="muted">Ничего не найдено</div>'
        : hits
            .map(
              (h) => `
          <div class="search-hit" data-note-path="${h.path}">
            <div class="search-hit-title">${h.title}</div>
            <div class="search-hit-snip">${h.snippet || h.path}</div>
          </div>`
            )
            .join('');
  }

  function searchByTag(tag) {
    const inp = document.getElementById('sidebar-search-input');
    if (inp) inp.value = `tag:${tag}`;
    if (window.innerWidth <= 860) {
      setMobSbPanel('search');
      openMobileSidebar();
    } else {
      document.querySelector('.subtab-btn[data-side-tab="files"]')?.click();
    }
    runSidebarSearch('', tag);
  }

  function openQuickSwitcher() {
    const modal = document.getElementById('modal-switcher');
    const inp = document.getElementById('switcher-input');
    modal.classList.remove('hidden');
    inp.value = '';
    renderSwitcherList('');
    inp.focus();
  }

  function renderSwitcherList(query) {
    const list = document.getElementById('switcher-list');
    const q = query.trim().toLowerCase();
    const cleanQ = q.startsWith('>') ? q.slice(1).trim() : q;
    const isCmdOnly = q.startsWith('>');

    const commands = [
      { id: 'cmd:daily', icon: 'sun', label: 'Открыть ежедневную заметку', hint: 'Daily' },
      { id: 'cmd:plan', icon: 'plus', label: 'Запланировать событие себе', hint: 'Календарь' },
      { id: 'cmd:calendar', icon: 'calendar', label: 'Перейти в Календарь и планы', hint: 'Ctrl+2' },
      { id: 'cmd:graph', icon: 'network', label: 'Открыть Граф связей', hint: 'Ctrl+3' },
      { id: 'cmd:database', icon: 'kanban', label: 'Открыть Базу заметок и Канбан', hint: 'Ctrl+4' },
      { id: 'cmd:sync', icon: 'refresh', label: 'Синхронизация (Телефон / Git)', hint: 'Sync' },
      { id: 'cmd:theme', icon: 'moon', label: 'Сменить тему (Тёмная / Светлая)', hint: 'Тема' }
    ];

    const matchedNotes = isCmdOnly
      ? []
      : notesMeta
          .filter((n) => !cleanQ || n.title.toLowerCase().includes(cleanQ) || n.path.toLowerCase().includes(cleanQ))
          .slice(0, 10);

    const matchedCmds = commands.filter(
      (c) => isCmdOnly || !cleanQ || c.label.toLowerCase().includes(cleanQ) || c.hint.toLowerCase().includes(cleanQ)
    );

    const rows = [];
    for (const m of matchedNotes) {
      rows.push(`
        <div class="switcher-item" data-sw-path="${window.ObsMarkdown.escHtml(m.path)}">
          <span class="sw-left">${window.ObsIcons.svg('fileText', 14)} ${window.ObsMarkdown.escHtml(m.title)}</span>
          <span class="muted">${window.ObsMarkdown.escHtml(m.folder || 'Vault')}</span>
        </div>`);
    }
    if (!isCmdOnly && cleanQ && !matchedNotes.some((m) => m.title.toLowerCase() === cleanQ)) {
      rows.push(
        `<div class="switcher-item" data-sw-create="${window.ObsMarkdown.escHtml(query.trim())}"><span class="sw-left">${window.ObsIcons.svg('filePlus', 14)} Создать заметку «${window.ObsMarkdown.escHtml(query.trim())}»</span><span class="muted">Enter</span></div>`
      );
    }
    if (matchedCmds.length > 0) {
      rows.push('<div class="ctx-label" style="margin-top:4px;">Команды</div>');
      for (const c of matchedCmds) {
        rows.push(`
          <div class="switcher-item" data-sw-cmd="${c.id}">
            <span class="sw-left">${window.ObsIcons.svg(c.icon, 14)} ${c.label}</span>
            <kbd class="kbd-hint">${c.hint}</kbd>
          </div>`);
      }
    }

    list.innerHTML = rows.join('');
    const first = list.querySelector('.switcher-item');
    if (first) first.classList.add('active');
  }

  function applyThemeIcon(theme) {
    const ico = document.querySelector('#btn-theme-toggle .ico');
    if (ico && window.ObsIcons) {
      ico.innerHTML = window.ObsIcons.svg(theme === 'dark' ? 'sun' : 'moon', 14);
    }
  }

  function initTheme() {
    const saved = localStorage.getItem('obs_theme') || 'dark';
    document.documentElement.setAttribute('data-theme', saved);
    applyThemeIcon(saved);
  }

  function initSse() {
    try {
      const es = new EventSource('/api/events');
      es.addEventListener('notes', () => {
        refreshMetadataOnly();
      });
      es.addEventListener('friends', () => {
        if (document.getElementById('view-calendar')?.classList.contains('active')) {
          window.ObsCalendar.refreshData();
        }
      });
    } catch {}
  }

  function registerServiceWorker() {
    if (window.Capacitor?.isNativePlatform?.() || window.__TAURI__ || window.__TAURI_INTERNALS__) return;
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  function bindEvents() {
    document.querySelectorAll('.nav-item[data-view], .mob-nav-btn[data-view]').forEach((b) => {
      b.addEventListener('click', () => {
        switchView(b.dataset.view);
        closeMobileSidebar();
      });
    });

    document.querySelectorAll('.subtab-btn[data-side-tab]').forEach((b) => {
      b.addEventListener('click', () => {
        document.getElementById('btn-bookmarks-toggle')?.classList.remove('active');
        document.querySelectorAll('.subtab-btn').forEach((x) => x.classList.remove('active'));
        document.querySelectorAll('.side-panel').forEach((p) => p.classList.remove('active'));
        b.classList.add('active');
        document.getElementById(`side-panel-${b.dataset.sideTab}`)?.classList.add('active');
      });
    });

    document.getElementById('btn-bookmarks-toggle')?.addEventListener('click', () => {
      const btn = document.getElementById('btn-bookmarks-toggle');
      const panel = document.getElementById('side-panel-bookmarks');
      const willOpen = !panel?.classList.contains('active');
      document.querySelectorAll('.side-panel').forEach((p) => p.classList.remove('active'));
      if (willOpen) {
        btn?.classList.add('active');
        panel?.classList.add('active');
        renderBookmarksList();
      } else {
        btn?.classList.remove('active');
        document.querySelector('.subtab-btn.active')?.dataset?.sideTab
          ? document.getElementById(`side-panel-${document.querySelector('.subtab-btn.active').dataset.sideTab}`)?.classList.add('active')
          : document.getElementById('side-panel-files')?.classList.add('active');
      }
    });

    document.getElementById('btn-bookmark-current')?.addEventListener('click', () => {
      if (activeNotePath && activeNotePath !== '__new_tab__') toggleBookmark(activeNotePath);
    });

    document.getElementById('bookmarks-list')?.addEventListener('click', (e) => {
      const delBtn = e.target.closest('[data-bookmark-del]');
      if (delBtn) {
        e.stopPropagation();
        bookmarks.delete(delBtn.dataset.bookmarkDel);
        saveBookmarks();
        renderBookmarksList();
        return;
      }
      const row = e.target.closest('[data-bookmark-open]');
      if (row) {
        openNote(row.dataset.bookmarkOpen);
        switchView('notes');
        closeMobileSidebar();
      }
    });

    document.getElementById('btn-open-sidebar')?.addEventListener('click', openMobileSidebar);
    document.getElementById('btn-close-sidebar')?.addEventListener('click', closeMobileSidebar);
    document.getElementById('sidebar-backdrop')?.addEventListener('click', closeMobileSidebar);

    // Mobile Drawer Floating Dock, Switcher Pills, Overflow Menu & Vault Header Menu
    const toggleMobSbMenu = (menuId, btnId) => {
      const target = document.getElementById(menuId);
      const willOpen = target?.classList.contains('hidden');
      closeMobSbPopovers();
      if (willOpen && target) {
        syncMobSbUi();
        target.classList.remove('hidden');
        document.getElementById('mob-sb-scrim')?.classList.remove('hidden');
        document.getElementById(btnId)?.setAttribute('aria-expanded', 'true');
      }
    };
    document.getElementById('mob-sb-scrim')?.addEventListener('click', closeMobSbPopovers);
    document.getElementById('btn-mob-sb-switcher')?.addEventListener('click', () => {
      toggleMobSbMenu('mob-sb-switcher-menu', 'btn-mob-sb-switcher');
    });
    document.getElementById('btn-mob-sb-more')?.addEventListener('click', () => {
      toggleMobSbMenu('mob-sb-more-menu', 'btn-mob-sb-more');
    });
    document.getElementById('btn-mob-sb-vault')?.addEventListener('click', () => {
      toggleMobSbMenu('mob-sb-vault-menu', 'btn-mob-sb-vault');
    });
    document.getElementById('btn-mob-sb-settings')?.addEventListener('click', () => {
      closeMobileSidebar();
      openSettingsModal();
    });
    document.getElementById('mob-sb-switcher-menu')?.addEventListener('click', (e) => {
      const viewBtn = e.target.closest('[data-mob-view]');
      if (viewBtn) {
        closeMobSbPopovers();
        switchView(viewBtn.dataset.mobView);
        closeMobileSidebar();
        return;
      }
      const panelBtn = e.target.closest('[data-mob-panel]');
      if (panelBtn) {
        closeMobSbPopovers();
        setMobSbPanel(panelBtn.dataset.mobPanel);
      }
    });
    document.getElementById('mob-sb-more-menu')?.addEventListener('click', (e) => {
      const sortBtn = e.target.closest('[data-mob-sort]');
      if (sortBtn) {
        fileSortMode = sortBtn.dataset.mobSort;
        localStorage.setItem('obs_file_sort', fileSortMode);
        renderTreeFromMeta();
        syncMobSbUi();
        closeMobSbPopovers();
        showToast(`Сортировка: ${SORT_LABELS[fileSortMode] || fileSortMode}`);
        return;
      }
      const actBtn = e.target.closest('[data-mob-sb-act]');
      if (!actBtn) return;
      const act = actBtn.dataset.mobSbAct;
      closeMobSbPopovers();
      if (act === 'new-note') {
        promptNewNote();
        closeMobileSidebar();
      } else if (act === 'new-folder') {
        createSubfolder('');
      } else if (act === 'daily') {
        document.getElementById('btn-daily-ribbon')?.click();
        closeMobileSidebar();
      } else if (act === 'expand-all') {
        collapsedFolders.clear();
        localStorage.setItem('obs_collapsed_folders', '[]');
        renderTreeFromMeta();
      } else if (act === 'collapse-all') {
        const allFolders = Array.from(getAllKnownFolderPaths());
        allFolders.forEach((f) => collapsedFolders.add(f));
        localStorage.setItem('obs_collapsed_folders', JSON.stringify(Array.from(collapsedFolders)));
        renderTreeFromMeta();
      } else if (act === 'close') {
        closeMobileSidebar();
      }
    });
    document.getElementById('mob-sb-vault-menu')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-mob-vault-act]');
      if (!btn) return;
      const act = btn.dataset.mobVaultAct;
      closeMobSbPopovers();
      if (act === 'theme') document.getElementById('btn-theme-toggle')?.click();
      else if (act === 'trash') { closeMobileSidebar(); document.getElementById('btn-open-trash')?.click(); }
      else if (act === 'shortcuts') { closeMobileSidebar(); document.getElementById('btn-open-shortcuts')?.click(); }
      else if (act === 'settings') { closeMobileSidebar(); openSettingsModal(); }
    });
    // Mirror desktop pending badge & connection dot to mobile drawer controls
    const mirrorConnAndBadge = () => {
      const srcDot = document.getElementById('conn-pill');
      const dstDot = document.getElementById('mob-sb-conn-pill');
      if (srcDot && dstDot) dstDot.className = srcDot.className;
      const srcBadge = document.getElementById('pending-badge');
      const dstBadge = document.getElementById('mob-sb-pending-badge');
      if (srcBadge && dstBadge) {
        dstBadge.textContent = srcBadge.textContent;
        dstBadge.classList.toggle('hidden', srcBadge.classList.contains('hidden'));
      }
    };
    mirrorConnAndBadge();
    if (window.MutationObserver) {
      const mo = new MutationObserver(mirrorConnAndBadge);
      const cp = document.getElementById('conn-pill');
      const pb = document.getElementById('pending-badge');
      if (cp) mo.observe(cp, { attributes: true, attributeFilter: ['class'] });
      if (pb) mo.observe(pb, { attributes: true, childList: true, characterData: true, subtree: true });
    }
    syncMobSbUi();

    const toggleDesktopSidebar = () => {
      const sb = document.getElementById('vault-sidebar');
      if (!sb) return;
      const collapsed = sb.classList.toggle('desktop-collapsed');
      document.body.classList.toggle('sidebar-collapsed', collapsed);
      localStorage.setItem('obs_sidebar_collapsed', collapsed ? '1' : '0');
    };
    const savedSbW = Number(localStorage.getItem('obs_sidebar_w'));
    let lastGoodSbW = savedSbW >= 200 && savedSbW <= 460 ? savedSbW : 252;
    document.documentElement.style.setProperty('--sidebar-w', `${lastGoodSbW}px`);

    const collapseDesktopSidebar = () => {
      const sb = document.getElementById('vault-sidebar');
      if (!sb) return;
      sb.classList.add('desktop-collapsed');
      document.body.classList.add('sidebar-collapsed');
      document.documentElement.style.setProperty('--sidebar-w', `${lastGoodSbW}px`);
      localStorage.setItem('obs_sidebar_collapsed', '1');
    };
    const expandDesktopSidebar = () => {
      const sb = document.getElementById('vault-sidebar');
      if (!sb) return;
      sb.classList.remove('desktop-collapsed');
      document.body.classList.remove('sidebar-collapsed');
      document.documentElement.style.setProperty('--sidebar-w', `${lastGoodSbW}px`);
      localStorage.setItem('obs_sidebar_collapsed', '0');
    };

    const resizer = document.getElementById('sidebar-resizer');
    if (resizer) {
      let dragging = false;
      let dragPointerId = null;
      const applyW = (px) => {
        const clamped = Math.max(200, Math.min(460, Math.round(px)));
        lastGoodSbW = clamped;
        document.documentElement.style.setProperty('--sidebar-w', `${clamped}px`);
        return clamped;
      };
      resizer.addEventListener('pointerdown', (e) => {
        if (window.innerWidth <= 860) return;
        e.preventDefault();
        dragging = true;
        dragPointerId = e.pointerId;
        document.body.classList.add('resizing-sidebar');
        resizer.setPointerCapture?.(e.pointerId);
      });
      const getRibbonRight = () => {
        const el = document.getElementById('app-ribbon');
        if (!el || window.innerWidth <= 860) return 0;
        const r = el.getBoundingClientRect();
        return r.width > 0 ? r.right : 0;
      };
      window.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const sbX = e.clientX - getRibbonRight();
        if (sbX < 130) {
          dragging = false;
          document.body.classList.remove('resizing-sidebar');
          if (dragPointerId !== null) resizer.releasePointerCapture?.(dragPointerId);
          dragPointerId = null;
          collapseDesktopSidebar();
          return;
        }
        applyW(sbX);
      });
      window.addEventListener('pointerup', (e) => {
        if (!dragging) return;
        dragging = false;
        dragPointerId = null;
        document.body.classList.remove('resizing-sidebar');
        const finalW = applyW(e.clientX - getRibbonRight());
        localStorage.setItem('obs_sidebar_w', String(finalW));
      });
      resizer.addEventListener('dblclick', () => {
        applyW(252);
        localStorage.setItem('obs_sidebar_w', '252');
      });
    }

    document.getElementById('btn-split-note')?.addEventListener('click', () => {
      window.ObsSplit?.openInSplit?.();
    });
    document.getElementById('btn-split-note-menu')?.addEventListener('click', () => {
      window.ObsSplit?.openInSplit?.();
    });

    // Back / Forward Note History buttons
    document.getElementById('btn-nav-back')?.addEventListener('click', () => {
      if (navIndex > 0) {
        navIndex -= 1;
        openNote(navHistory[navIndex], { skipHistory: true });
      }
    });
    document.getElementById('btn-nav-forward')?.addEventListener('click', () => {
      if (navIndex < navHistory.length - 1) {
        navIndex += 1;
        openNote(navHistory[navIndex], { skipHistory: true });
      }
    });

    // Right Inspector Tabs (Links / TOC / Graph / History)
    const INSP_META = {
      links: { ico: 'link2', lbl: 'Обратные ссылки' },
      toc: { ico: 'list', lbl: 'Структура' },
      graph: { ico: 'network', lbl: 'Локальный граф' },
      history: { ico: 'history', lbl: 'История версий' }
    };
    const syncMobInspUi = (tabName) => {
      const cur = tabName || localStorage.getItem('obs_inspector_tab') || 'links';
      const info = INSP_META[cur] || INSP_META.links;
      const icoEl = document.getElementById('mob-insp-cur-ico');
      const lblEl = document.getElementById('mob-insp-cur-lbl');
      if (icoEl) icoEl.innerHTML = window.ObsIcons.svg(info.ico, 18);
      if (lblEl) lblEl.textContent = info.lbl;
      document.querySelectorAll('#mob-insp-switcher-menu .mob-sb-chip[data-mob-insp-tab]').forEach((b) => {
        b.classList.toggle('active', b.dataset.mobInspTab === cur);
      });
    };
    const setInspectorTab = (tabName) => {
      document.querySelectorAll('.insp-tab-btn[data-insp-tab]').forEach((b) => {
        b.classList.toggle('active', b.dataset.inspTab === tabName);
      });
      document.querySelectorAll('.insp-pane[data-insp-pane]').forEach((p) => {
        p.classList.toggle('active', p.dataset.inspPane === tabName);
      });
      localStorage.setItem('obs_inspector_tab', tabName);
      syncMobInspUi(tabName);
      if (tabName === 'graph') window.ObsEditor?.refreshLocalGraph?.();
    };
    const savedInspTab = localStorage.getItem('obs_inspector_tab');
    if (savedInspTab && ['links', 'toc', 'graph', 'history'].includes(savedInspTab)) {
      setInspectorTab(savedInspTab);
    } else {
      syncMobInspUi('links');
    }
    document.querySelector('.inspector-tabs')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.insp-tab-btn[data-insp-tab]');
      if (btn) setInspectorTab(btn.dataset.inspTab);
    });

    // Mobile Right Inspector Floating Dock, Switcher Pills & Overflow Menu
    const toggleMobInspMenu = (menuId, btnId) => {
      const target = document.getElementById(menuId);
      const willOpen = target?.classList.contains('hidden');
      closeMobInspPopovers();
      if (willOpen && target) {
        syncMobInspUi();
        target.classList.remove('hidden');
        document.getElementById('mob-insp-scrim')?.classList.remove('hidden');
        document.getElementById(btnId)?.setAttribute('aria-expanded', 'true');
      }
    };
    document.getElementById('mob-insp-scrim')?.addEventListener('click', closeMobInspPopovers);
    document.getElementById('btn-mob-insp-switcher')?.addEventListener('click', () => {
      toggleMobInspMenu('mob-insp-switcher-menu', 'btn-mob-insp-switcher');
    });
    document.getElementById('btn-mob-insp-more')?.addEventListener('click', () => {
      toggleMobInspMenu('mob-insp-more-menu', 'btn-mob-insp-more');
    });
    document.getElementById('btn-mob-insp-refresh')?.addEventListener('click', () => {
      closeMobInspPopovers();
      window.ObsEditor?.refreshLocalGraph?.();
      showToast('Данные обновлены');
    });
    document.getElementById('mob-insp-switcher-menu')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-mob-insp-tab]');
      if (!btn) return;
      closeMobInspPopovers();
      setInspectorTab(btn.dataset.mobInspTab);
    });
    document.getElementById('mob-insp-more-menu')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-mob-insp-act]');
      if (!btn) return;
      const act = btn.dataset.mobInspAct;
      closeMobInspPopovers();
      if (act === 'refresh') {
        window.ObsEditor?.refreshLocalGraph?.();
        showToast('Данные обновлены');
      } else if (act === 'export') {
        closeMobileSidebar();
        document.querySelector('[data-mob-note-act="export"]')?.click();
      } else if (act === 'print') {
        closeMobileSidebar();
        document.querySelector('[data-mob-note-act="print"]')?.click();
      } else if (act === 'close') {
        closeMobileSidebar();
      }
    });

    // Collapse / Expand All Folders button in file tree
    document.getElementById('btn-toggle-folders')?.addEventListener('click', () => {
      const allFolders = Array.from(getAllKnownFolderPaths());
      if (allFolders.length === 0) return;
      const anyExpanded = allFolders.some((f) => !collapsedFolders.has(f));
      if (anyExpanded) allFolders.forEach((f) => collapsedFolders.add(f));
      else collapsedFolders.clear();
      localStorage.setItem('obs_collapsed_folders', JSON.stringify(Array.from(collapsedFolders)));
      renderTreeFromMeta();
    });
    if (localStorage.getItem('obs_sidebar_collapsed') === '1') {
      document.getElementById('vault-sidebar')?.classList.add('desktop-collapsed');
      document.body.classList.add('sidebar-collapsed');
    }
    document.getElementById('btn-toggle-sidebar-desktop')?.addEventListener('click', toggleDesktopSidebar);
    document.querySelectorAll('[data-expand-sidebar]').forEach((b) => {
      b.addEventListener('click', expandDesktopSidebar);
    });

    // Overflow popover menus (Editor "⋯" & Calendar "⋯")
    const closeAllPopovers = () => {
      document.querySelectorAll('.popover-menu:not(.hidden)').forEach((m) => m.classList.add('hidden'));
    };
    const wirePopover = (btnId, menuId) => {
      const btn = document.getElementById(btnId);
      const menu = document.getElementById(menuId);
      if (!btn || !menu) return;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const wasHidden = menu.classList.contains('hidden');
        closeAllPopovers();
        if (wasHidden) menu.classList.remove('hidden');
      });
      menu.addEventListener('click', (e) => {
        if (e.target.closest('button')) closeAllPopovers();
      });
    };
    wirePopover('btn-editor-more', 'editor-more-menu');
    wirePopover('btn-mobile-editor-more', 'mobile-note-menu');
    wirePopover('btn-cal-more', 'cal-more-menu');
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.menu-anchor')) closeAllPopovers();
      if (!e.target.closest('.mobile-fab-wrap')) {
        document.getElementById('mobile-fab-menu')?.classList.add('hidden');
      }
    });

    // Mobile Note Overflow Menu ("⋮") delegates straight to existing handlers
    document.getElementById('mobile-note-menu')?.addEventListener('click', async (e) => {
      const modeBtn = e.target.closest('[data-mob-mode]');
      if (modeBtn) {
        window.ObsEditor?.setMode?.(modeBtn.dataset.mobMode);
        closeAllPopovers();
        return;
      }
      const actBtn = e.target.closest('[data-mob-note-act]');
      if (!actBtn) return;
      const act = actBtn.dataset.mobNoteAct;
      closeAllPopovers();
      if (act === 'rename') {
        const cur = window.ObsEditor?.getCurrentDoc?.();
        if (!cur) return;
        const nextTitle = prompt('Новое название заметки:', cur.meta.title);
        if (!nextTitle || !nextTitle.trim() || nextTitle.trim() === cur.meta.title) return;
        const newPath = cur.meta.folder ? `${cur.meta.folder}/${nextTitle.trim()}.md` : `${nextTitle.trim()}.md`;
        await renameNote(cur.meta.path, newPath);
      } else if (act === 'image') document.getElementById('btn-upload-img')?.click();
      else if (act === 'voice') document.getElementById('btn-record-voice')?.click();
      else if (act === 'template') document.getElementById('btn-template-note')?.click();
      else if (act === 'save') document.getElementById('btn-save-note')?.click();
      else if (act === 'export') document.getElementById('btn-export-note-md')?.click();
      else if (act === 'print') document.getElementById('btn-print-note')?.click();
      else if (act === 'zen') document.getElementById('btn-zen-mode')?.click();
      else if (act === 'delete') document.getElementById('btn-delete-note')?.click();
    });

    // Mobile Floating "+" Action Menu
    document.getElementById('btn-mobile-fab')?.addEventListener('click', (e) => {
      e.stopPropagation();
      closeAllPopovers();
      document.getElementById('mobile-tabs-sheet')?.classList.add('hidden');
      document.getElementById('mobile-sheet-backdrop')?.classList.add('hidden');
      document.getElementById('mobile-fab-menu')?.classList.toggle('hidden');
    });
    document.getElementById('mobile-fab-menu')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-fab-act]');
      if (!btn) return;
      const act = btn.dataset.fabAct;
      document.getElementById('mobile-fab-menu')?.classList.add('hidden');
      if (act === 'new-note') {
        document.getElementById('btn-new-note')?.click();
      } else if (act === 'daily') {
        openDailyNote();
      } else if (act === 'event') {
        switchView('calendar');
        document.getElementById('btn-plan-self')?.click();
      } else if (act === 'voice') {
        switchView('notes');
        setTimeout(() => document.getElementById('btn-record-voice')?.click(), 60);
      }
    });

    // Mobile Tabs Bottom Sheet ("[N]" button in floating capsule)
    const openTabsSheet = () => {
      closeAllPopovers();
      document.getElementById('mobile-fab-menu')?.classList.add('hidden');
      renderTabs();
      document.getElementById('mobile-tabs-sheet')?.classList.remove('hidden');
      document.getElementById('mobile-sheet-backdrop')?.classList.remove('hidden');
    };
    const closeTabsSheet = () => {
      document.getElementById('mobile-tabs-sheet')?.classList.add('hidden');
      document.getElementById('mobile-sheet-backdrop')?.classList.add('hidden');
    };
    document.getElementById('btn-mobile-tabs')?.addEventListener('click', openTabsSheet);
    document.getElementById('btn-close-tabs-sheet')?.addEventListener('click', closeTabsSheet);
    document.getElementById('mobile-sheet-backdrop')?.addEventListener('click', closeTabsSheet);
    document.getElementById('btn-mobile-tabs-new')?.addEventListener('click', () => {
      closeTabsSheet();
      document.getElementById('btn-new-note')?.click();
    });
    document.getElementById('mobile-tabs-sheet-list')?.addEventListener('click', (e) => {
      const closeBtn = e.target.closest('[data-mob-close-tab]');
      if (closeBtn) {
        e.stopPropagation();
        const p = closeBtn.dataset.mobCloseTab;
        openTabs = openTabs.filter((t) => t !== p);
        if (activeNotePath === p) {
          activeNotePath = openTabs[openTabs.length - 1] || null;
          if (activeNotePath) openNote(activeNotePath);
          else window.ObsEditor.loadDocument(null);
        }
        renderTabs();
        return;
      }
      const row = e.target.closest('[data-mob-tab-path]');
      if (row) {
        closeTabsSheet();
        openNote(row.dataset.mobTabPath);
        switchView('notes');
      }
    });
    document.getElementById('btn-open-shortcuts')?.addEventListener('click', () => {
      document.getElementById('modal-shortcuts')?.classList.remove('hidden');
    });
    document.getElementById('btn-close-shortcuts')?.addEventListener('click', () => {
      document.getElementById('modal-shortcuts')?.classList.add('hidden');
    });

    document.getElementById('btn-theme-toggle')?.addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme');
      const next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('obs_theme', next);
      if (typeof applyAccent === 'function') applyAccent(localStorage.getItem('obs_accent') || 'teal', next);
      const sel = document.getElementById('set-theme-select');
      if (sel) sel.value = next;
      applyThemeIcon(next);
    });

    // Obsidian-style Settings Panel controls
    const savedSetTab = localStorage.getItem('obs_settings_tab');
    if (savedSetTab) openSettingsTab(savedSetTab);
    document.querySelector('.settings-nav')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-set-tab]');
      if (!btn) return;
      openSettingsTab(btn.dataset.setTab);
      if (window.innerWidth <= 860) {
        setSettingsMobPage('detail', btn.dataset.setTab);
      }
    });
    document.getElementById('view-sync')?.addEventListener('click', (e) => {
      const jump = e.target.closest('[data-jump-set-tab]');
      if (!jump) return;
      openSettingsTab(jump.dataset.jumpSetTab);
      if (window.innerWidth <= 860) {
        setSettingsMobPage('detail', jump.dataset.jumpSetTab);
      }
    });
    document.getElementById('btn-settings-mob-back')?.addEventListener('click', () => {
      const modal = document.getElementById('view-sync');
      if (modal?.dataset.mobPage === 'detail') {
        setSettingsMobPage('index');
      } else {
        closeSettingsModal();
      }
    });
    document.getElementById('btn-open-settings')?.addEventListener('click', (e) => {
      e.stopPropagation();
      openSettingsModal();
    });
    document.getElementById('btn-settings-close')?.addEventListener('click', closeSettingsModal);
    document.getElementById('view-sync')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget && window.innerWidth > 860) closeSettingsModal();
    });
    document.getElementById('btn-set-open-trash')?.addEventListener('click', () => {
      document.getElementById('btn-open-trash')?.click();
    });

    // Settings search filter
    document.getElementById('settings-search-input')?.addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      document.querySelectorAll('.settings-nav-item[data-set-tab]').forEach((btn) => {
        const txt = btn.textContent.toLowerCase();
        const pane = document.querySelector(`.settings-pane[data-set-pane="${btn.dataset.setTab}"]`);
        const paneMatch = pane && pane.textContent.toLowerCase().includes(q);
        btn.classList.toggle('hidden', Boolean(q) && !txt.includes(q) && !paneMatch);
      });
      document.querySelectorAll('.settings-nav-card[data-set-group]').forEach((card) => {
        const hasVisible = Boolean(card.querySelector('.settings-nav-item:not(.hidden)'));
        card.classList.toggle('hidden', !hasVisible);
        const grp = card.dataset.setGroup;
        document.querySelector(`.settings-nav-group[data-set-group="${grp}"]`)?.classList.toggle('hidden', !hasVisible);
      });
      if (q && window.innerWidth > 860) {
        const firstVisible = document.querySelector('.settings-nav-item[data-set-tab]:not(.hidden)');
        if (firstVisible) openSettingsTab(firstVisible.dataset.setTab);
      }
      document.querySelectorAll('.settings-pane .setting-row').forEach((row) => {
        row.classList.toggle('hidden', Boolean(q) && !row.textContent.toLowerCase().includes(q));
      });
    });

    // Live appearance & editor preferences
    const applyFontSize = (sz) => {
      document.documentElement.style.setProperty('--editor-font-size', sz);
      localStorage.setItem('obs_editor_font_size', sz);
    };
    const applyFontFamily = (fam) => {
      const map = {
        sans: 'var(--font-sans)',
        serif: 'var(--font-serif)',
        mono: 'var(--font-mono)'
      };
      document.documentElement.style.setProperty('--editor-font-family', map[fam] || map.sans);
      localStorage.setItem('obs_editor_font_family', fam in map ? fam : 'sans');
    };
    const applyLineWidth = (mw) => {
      document.documentElement.style.setProperty('--editor-max-w', mw);
      localStorage.setItem('obs_editor_max_w', mw);
    };

    const ACCENT_PRESETS = {
      teal: { dark: '#2dd4bf', strong: '#0d9488', light: '#0f766e' },
      violet: { dark: '#a78bfa', strong: '#7c3aed', light: '#6d28d9' },
      blue: { dark: '#60a5fa', strong: '#2563eb', light: '#1d4ed8' },
      indigo: { dark: '#818cf8', strong: '#4f46e5', light: '#4338ca' },
      rose: { dark: '#fb7185', strong: '#e11d48', light: '#be123c' },
      amber: { dark: '#fbbf24', strong: '#d97706', light: '#b45309' },
      emerald: { dark: '#34d399', strong: '#059669', light: '#047857' }
    };
    const hexToRgb = (hex) => {
      const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
      if (!m) return null;
      const n = parseInt(m[1], 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    };
    const mixRgb = (rgb, target, t) => rgb.map((c, i) => Math.round(c + (target[i] - c) * t));
    const rgbToHex = (rgb) => `#${rgb.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('')}`;
    const applyAccent = (accentVal, themeOverride) => {
      const theme = themeOverride || document.documentElement.getAttribute('data-theme') || 'dark';
      const isLight = theme === 'light';
      const preset = ACCENT_PRESETS[accentVal];
      let accentHex, strongHex;
      if (preset) {
        accentHex = isLight ? preset.light : preset.dark;
        strongHex = preset.strong;
      } else if (hexToRgb(accentVal)) {
        const rgb = hexToRgb(accentVal);
        strongHex = rgbToHex(rgb);
        accentHex = isLight ? rgbToHex(mixRgb(rgb, [0, 0, 0], 0.22)) : rgbToHex(mixRgb(rgb, [255, 255, 255], 0.28));
      } else {
        accentVal = 'teal';
        accentHex = isLight ? ACCENT_PRESETS.teal.light : ACCENT_PRESETS.teal.dark;
        strongHex = ACCENT_PRESETS.teal.strong;
      }
      const [ar, ag, ab] = hexToRgb(accentHex);
      const [sr, sg, sb] = hexToRgb(strongHex);
      const rootStyle = document.documentElement.style;
      rootStyle.setProperty('--accent', accentHex);
      rootStyle.setProperty('--accent-strong', strongHex);
      rootStyle.setProperty('--accent-soft', `rgba(${isLight ? `${sr},${sg},${sb}` : `${ar},${ag},${ab}`}, ${isLight ? 0.11 : 0.16})`);
      rootStyle.setProperty('--accent-chip-bg', `rgba(${sr},${sg},${sb}, ${isLight ? 0.11 : 0.2})`);
      rootStyle.setProperty('--accent-chip-border', `rgba(${ar},${ag},${ab}, ${isLight ? 0.28 : 0.34})`);
      rootStyle.setProperty('--accent-chip-text', isLight ? accentHex : rgbToHex(mixRgb([ar, ag, ab], [255, 255, 255], 0.72)));
      rootStyle.setProperty('--accent-glow', `rgba(${sr},${sg},${sb}, ${isLight ? 0.26 : 0.36})`);
      localStorage.setItem('obs_accent', accentVal);
      document.querySelectorAll('#set-accent-swatches .accent-swatch').forEach((b) => {
        b.classList.toggle('active', b.dataset.accentPreset === accentVal);
      });
      const customInp = document.getElementById('set-accent-custom');
      if (customInp) customInp.value = strongHex;
    };

    const savedFs = localStorage.getItem('obs_editor_font_size');
    const savedFam = localStorage.getItem('obs_editor_font_family') || 'sans';
    const savedLw = localStorage.getItem('obs_editor_max_w');
    const savedAccent = localStorage.getItem('obs_accent') || 'teal';
    const savedSpell = localStorage.getItem('obs_spellcheck') !== '0';
    if (savedFs) {
      applyFontSize(savedFs);
      const fsSel = document.getElementById('set-font-size');
      if (fsSel) fsSel.value = savedFs;
    }
    applyFontFamily(savedFam);
    const famSel = document.getElementById('set-font-family');
    if (famSel) famSel.value = savedFam;
    if (savedLw) {
      applyLineWidth(savedLw);
      const lwSel = document.getElementById('set-line-width');
      if (lwSel) lwSel.value = savedLw;
    }
    applyAccent(savedAccent);

    const spellCb = document.getElementById('set-spellcheck');
    if (spellCb) spellCb.checked = savedSpell;
    const applySpellcheck = (on) => {
      const ta = document.getElementById('note-editor');
      if (ta) ta.spellcheck = on;
      document.querySelectorAll('[data-blk-live]').forEach((el) => { el.spellcheck = on; });
      localStorage.setItem('obs_spellcheck', on ? '1' : '0');
    };
    applySpellcheck(savedSpell);

    document.getElementById('set-theme-select')?.addEventListener('change', (e) => {
      const next = e.target.value;
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('obs_theme', next);
      applyAccent(localStorage.getItem('obs_accent') || 'teal', next);
      applyThemeIcon(next);
    });
    document.getElementById('set-accent-swatches')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.accent-swatch[data-accent-preset]');
      if (btn) applyAccent(btn.dataset.accentPreset);
    });
    document.getElementById('set-accent-custom')?.addEventListener('input', (e) => {
      applyAccent(e.target.value);
    });
    document.getElementById('set-font-size')?.addEventListener('change', (e) => applyFontSize(e.target.value));
    document.getElementById('set-font-family')?.addEventListener('change', (e) => applyFontFamily(e.target.value));
    document.getElementById('set-line-width')?.addEventListener('change', (e) => applyLineWidth(e.target.value));

    // Mobile edge-swipe gestures for opening/closing left & right drawers
    let swipeStart = null;
    document.addEventListener('touchstart', (e) => {
      if (window.innerWidth > 860 || e.touches.length !== 1) { swipeStart = null; return; }
      const t = e.touches[0];
      const settingsOpen = !document.getElementById('view-sync')?.classList.contains('hidden');
      const modalOpen = Boolean(document.querySelector('.modal:not(.hidden)'));
      if (settingsOpen || modalOpen) { swipeStart = null; return; }
      if (document.body.dataset.view === 'canvas') { swipeStart = null; return; }
      const target = e.target;
      const inScrollX = target.closest?.('.tabs-bar, .cv-style-bar, .cv-toolbar, .mobile-kb-bar, pre, table, input, textarea, select, [contenteditable="true"]');
      const leftOpen = document.getElementById('vault-sidebar')?.classList.contains('open');
      const rightOpen = document.getElementById('inspector-panel')?.classList.contains('mobile-show');
      if (!leftOpen && !rightOpen && inScrollX) { swipeStart = null; return; }
      swipeStart = {
        x: t.clientX,
        y: t.clientY,
        w: window.innerWidth,
        leftOpen,
        rightOpen,
        time: Date.now()
      };
    }, { passive: true });
    document.addEventListener('touchend', (e) => {
      if (!swipeStart || e.changedTouches.length !== 1) return;
      const s = swipeStart;
      swipeStart = null;
      if (Date.now() - s.time > 450) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - s.x;
      const dy = t.clientY - s.y;
      if (Math.abs(dy) > 48 || Math.abs(dx) < 58 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
      if (s.leftOpen && dx < -58) {
        closeMobileSidebar();
      } else if (s.rightOpen && dx > 58) {
        closeMobileSidebar();
      } else if (!s.leftOpen && !s.rightOpen) {
        if (s.x <= 28 && dx > 60) {
          openMobileSidebar();
        } else if (s.x >= s.w - 28 && dx < -60 && document.body.dataset.view === 'notes') {
          closeMobileOverlays();
          document.getElementById('inspector-panel')?.classList.add('mobile-show');
          document.getElementById('sidebar-backdrop')?.classList.remove('hidden');
        }
      }
    }, { passive: true });
    document.getElementById('set-zen-toggle')?.addEventListener('change', (e) => {
      document.body.classList.toggle('zen-mode', e.target.checked);
      document.getElementById('btn-zen-mode')?.classList.toggle('active', e.target.checked);
    });
    document.getElementById('set-editor-mode')?.addEventListener('change', (e) => {
      window.ObsEditor?.setMode?.(e.target.value);
    });
    document.getElementById('set-spellcheck')?.addEventListener('change', (e) => applySpellcheck(e.target.checked));

    document.getElementById('btn-daily-ribbon')?.addEventListener('click', openDailyNote);
    document.getElementById('btn-mobile-daily')?.addEventListener('click', openDailyNote);
    document.getElementById('btn-empty-daily')?.addEventListener('click', openDailyNote);
    document.getElementById('btn-empty-calendar')?.addEventListener('click', () => switchView('calendar'));

    const createUntitledInFolder = async (folderPath = '') => {
      const existing = new Set(notesMeta.map((m) => m.path.toLowerCase()));
      const prefix = folderPath ? `${folderPath}/` : '';
      let path = `${prefix}Без названия.md`;
      if (existing.has(path.toLowerCase())) {
        for (let i = 1; i < 1000; i++) {
          const cand = `${prefix}Без названия ${i}.md`;
          if (!existing.has(cand.toLowerCase())) {
            path = cand;
            break;
          }
        }
      }
      if (folderPath) {
        collapsedFolders.delete(folderPath);
        localStorage.setItem('obs_collapsed_folders', JSON.stringify(Array.from(collapsedFolders)));
      }
      const title = path.split('/').pop().replace(/\.md$/i, '');
      await createAndOpenNote(path, `# ${title}\n\n`);
      switchView('notes');
      requestAnimationFrame(() => {
        const treeEl = document.getElementById('file-tree');
        const row = Array.from(treeEl?.querySelectorAll('.tree-file[data-note-path]') || []).find(
          (el) => el.dataset.notePath === path
        );
        if (row && window.innerWidth > 860) {
          const nameSpan = row.querySelector('.tree-name');
          if (nameSpan) row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        }
      });
    };

    const promptNewNote = async () => {
      await createUntitledInFolder('');
    };
    document.getElementById('btn-new-note')?.addEventListener('click', promptNewNote);
    document.getElementById('btn-empty-new')?.addEventListener('click', promptNewNote);

    const createSubfolder = async (parentPath = '') => {
      const existing = new Set(Array.from(getAllKnownFolderPaths()).map((p) => p.toLowerCase()));
      const prefix = parentPath ? `${parentPath}/` : '';
      let folderPath = `${prefix}Новая папка`;
      if (existing.has(folderPath.toLowerCase())) {
        for (let i = 1; i < 1000; i++) {
          const cand = `${prefix}Новая папка ${i}`;
          if (!existing.has(cand.toLowerCase())) {
            folderPath = cand;
            break;
          }
        }
      }
      emptyFolders.add(folderPath);
      if (parentPath) collapsedFolders.delete(parentPath);
      collapsedFolders.delete(folderPath);
      saveEmptyFolders();
      localStorage.setItem('obs_collapsed_folders', JSON.stringify(Array.from(collapsedFolders)));
      renderTreeFromMeta();
      showToast(`Создана папка «${folderPath}»`);
      try {
        await window.ObsSync.apiFetch('/api/folders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: folderPath })
        });
      } catch {}
    };

    document.getElementById('btn-new-folder')?.addEventListener('click', () => createSubfolder(''));

    // Context menu (ПКМ) for file tree notes, folders, and open tabs
    const ctxMenuEl = document.getElementById('tree-ctx-menu');
    const closeCtxMenu = () => ctxMenuEl?.classList.add('hidden');
    const openCtxMenu = (x, y, items) => {
      if (!ctxMenuEl) return;
      ctxMenuEl.innerHTML = items
        .map((it, idx) => {
          if (it.sep) return '<div class="ctx-sep"></div>';
          return `<button type="button" class="${it.danger ? 'danger' : ''}" data-ctx-idx="${idx}">${it.icon ? window.ObsIcons.svg(it.icon, 14) : ''} ${window.ObsMarkdown.escHtml(it.label)}</button>`;
        })
        .join('');
      ctxMenuEl.classList.remove('hidden');
      const rect = ctxMenuEl.getBoundingClientRect();
      ctxMenuEl.style.left = `${Math.max(8, Math.min(window.innerWidth - rect.width - 8, x))}px`;
      ctxMenuEl.style.top = `${Math.max(8, Math.min(window.innerHeight - rect.height - 8, y))}px`;
      ctxMenuEl._handlers = items;
    };
    ctxMenuEl?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-ctx-idx]');
      if (!btn) return;
      const item = ctxMenuEl._handlers?.[Number(btn.dataset.ctxIdx)];
      closeCtxMenu();
      await item?.onClick?.();
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#tree-ctx-menu')) closeCtxMenu();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeCtxMenu();
    });

    const duplicateNote = async (srcPath) => {
      const doc = (await window.ObsDB.getNote(srcPath)) || (await fetchNoteDoc(srcPath));
      if (!doc) return;
      const dir = srcPath.includes('/') ? srcPath.split('/').slice(0, -1).join('/') + '/' : '';
      const stem = srcPath.split('/').pop().replace(/\.md$/i, '');
      const existing = new Set(notesMeta.map((m) => m.path.toLowerCase()));
      let target = `${dir}${stem} (копия).md`;
      for (let i = 2; existing.has(target.toLowerCase()) && i < 100; i++) {
        target = `${dir}${stem} (копия ${i}).md`;
      }
      await createAndOpenNote(target, doc.content || `# ${stem}\n\n`);
      showToast('Создана копия заметки');
    };

    document.getElementById('file-tree')?.addEventListener('contextmenu', (e) => {
      const fileEl = e.target.closest('.tree-file[data-note-path]');
      if (fileEl) {
        e.preventDefault();
        const p = fileEl.dataset.notePath;
        const isBm = bookmarks.has(p);
        openCtxMenu(e.clientX, e.clientY, [
          { icon: 'columns', label: 'Открыть рядом (сплит)', onClick: () => window.ObsSplit?.openInSplit?.(p) },
          { icon: 'pencil', label: 'Переименовать (F2)', onClick: () => fileEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) },
          { icon: 'bookmark', label: isBm ? 'Убрать из закладок' : 'Добавить в закладки', onClick: () => toggleBookmark(p) },
          { icon: 'copy', label: 'Дублировать', onClick: () => duplicateNote(p) },
          { sep: true },
          { icon: 'trash', label: 'Удалить в корзину', danger: true, onClick: () => deleteNote(p) }
        ]);
        return;
      }
      const folderEl = e.target.closest('.tree-folder-hdr[data-folder-path]');
      if (folderEl) {
        e.preventDefault();
        const fp = folderEl.dataset.folderPath;
        const hasNotes = notesMeta.some((m) => m.path.startsWith(`${fp}/`));
        const hasSubs = Array.from(getAllKnownFolderPaths()).some((k) => k.startsWith(`${fp}/`));
        const items = [
          { icon: 'filePlus', label: 'Новая заметка в папке', onClick: () => createUntitledInFolder(fp) },
          { icon: 'folderPlus', label: 'Новая подпапка', onClick: () => createSubfolder(fp) },
          { icon: 'pencil', label: 'Переименовать папку', onClick: () => folderEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) }
        ];
        if (!hasNotes && !hasSubs) {
          items.push({ sep: true });
          items.push({
            icon: 'trash',
            label: 'Удалить пустую папку',
            danger: true,
            onClick: () => {
              emptyFolders.delete(fp);
              collapsedFolders.delete(fp);
              saveEmptyFolders();
              localStorage.setItem('obs_collapsed_folders', JSON.stringify(Array.from(collapsedFolders)));
              renderTreeFromMeta();
            }
          });
        }
        openCtxMenu(e.clientX, e.clientY, items);
      }
    });

    document.getElementById('tabs-bar')?.addEventListener('contextmenu', (e) => {
      const tab = e.target.closest('.tab-item[data-tab-path]');
      if (!tab) return;
      const p = tab.dataset.tabPath;
      if (!p || p === NEW_TAB_PATH) return;
      e.preventDefault();
      const isBm = bookmarks.has(p);
      openCtxMenu(e.clientX, e.clientY, [
        { icon: 'columns', label: 'Открыть рядом (сплит)', onClick: () => window.ObsSplit?.openInSplit?.(p) },
        { icon: 'bookmark', label: isBm ? 'Убрать из закладок' : 'Добавить в закладки', onClick: () => toggleBookmark(p) },
        { sep: true },
        {
          icon: 'x',
          label: 'Закрыть вкладку',
          onClick: () => {
            openTabs = openTabs.filter((t) => t !== p);
            if (activeNotePath === p) {
              activeNotePath = openTabs[openTabs.length - 1] || null;
              if (activeNotePath === NEW_TAB_PATH) openNewTabScreen();
              else if (activeNotePath) openNote(activeNotePath);
              else window.ObsEditor.loadDocument(null);
            }
            renderTabs();
          }
        },
        {
          icon: 'x',
          label: 'Закрыть другие вкладки',
          onClick: () => {
            openTabs = [p];
            activeNotePath = p;
            openNote(p);
            renderTabs();
          }
        },
        {
          icon: 'trash',
          label: 'Закрыть все вкладки',
          danger: true,
          onClick: () => {
            openTabs = [];
            activeNotePath = null;
            document.getElementById('new-tab-screen')?.classList.add('hidden');
            window.ObsEditor.loadDocument(null);
            renderTabs();
          }
        }
      ]);
    });

    const fileTreeEl = document.getElementById('file-tree');
    fileTreeEl?.addEventListener('click', (e) => {
      const delFld = e.target.closest('[data-del-folder]');
      if (delFld) {
        e.stopPropagation();
        const fp = delFld.dataset.delFolder;
        emptyFolders.delete(fp);
        collapsedFolders.delete(fp);
        saveEmptyFolders();
        localStorage.setItem('obs_collapsed_folders', JSON.stringify(Array.from(collapsedFolders)));
        renderTreeFromMeta();
        return;
      }
      const folderHdr = e.target.closest('.tree-folder-hdr');
      if (folderHdr) {
        const fp = folderHdr.dataset.folderPath;
        if (collapsedFolders.has(fp)) collapsedFolders.delete(fp);
        else collapsedFolders.add(fp);
        localStorage.setItem('obs_collapsed_folders', JSON.stringify(Array.from(collapsedFolders)));
        renderTreeFromMeta();
        return;
      }
      const fileEl = e.target.closest('.tree-file[data-note-path]');
      if (fileEl) {
        if (e.altKey || e.ctrlKey || e.metaKey) {
          window.ObsSplit?.openInSplit?.(fileEl.dataset.notePath);
          return;
        }
        openNote(fileEl.dataset.notePath);
        switchView('notes');
      }
    });

    const startInlineRename = (rowEl, currentLabel, onCommit) => {
      const nameSpan = rowEl?.querySelector('.tree-name');
      if (!nameSpan || rowEl.querySelector('.tree-rename-input')) return;
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'tree-rename-input';
      input.value = currentLabel;
      let done = false;
      const finish = async (save) => {
        if (done) return;
        done = true;
        const val = input.value.trim().replace(/[\\:*?"<>|]/g, '').replace(/^\/+|\/+$/g, '');
        if (save && val && val !== currentLabel) {
          await onCommit(val);
        } else {
          renderTreeFromMeta();
        }
      };
      input.addEventListener('click', (ev) => ev.stopPropagation());
      input.addEventListener('dblclick', (ev) => ev.stopPropagation());
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          finish(true);
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          finish(false);
        }
      });
      input.addEventListener('blur', () => finish(true));
      rowEl.setAttribute('draggable', 'false');
      nameSpan.replaceWith(input);
      input.focus();
      input.select();
    };

    const renameFolder = async (oldFolder, newName) => {
      const parts = oldFolder.split('/');
      parts[parts.length - 1] = newName;
      const newFolder = parts.join('/');
      if (newFolder === oldFolder) return;
      const prefix = `${oldFolder}/`;
      const affected = notesMeta.filter((m) => m.path.startsWith(prefix)).map((m) => m.path);
      if (emptyFolders.has(oldFolder)) {
        emptyFolders.delete(oldFolder);
        emptyFolders.add(newFolder);
        saveEmptyFolders();
      }
      for (const fp of Array.from(emptyFolders)) {
        if (fp.startsWith(prefix)) {
          emptyFolders.delete(fp);
          emptyFolders.add(`${newFolder}/${fp.slice(prefix.length)}`);
          saveEmptyFolders();
        }
      }
      if (collapsedFolders.delete(oldFolder)) {
        collapsedFolders.add(newFolder);
        localStorage.setItem('obs_collapsed_folders', JSON.stringify(Array.from(collapsedFolders)));
      }
      for (const p of affected) {
        await renameNote(p, `${newFolder}/${p.slice(prefix.length)}`);
      }
      renderTreeFromMeta();
    };

    fileTreeEl?.addEventListener('dblclick', (e) => {
      const fileEl = e.target.closest('.tree-file[data-note-path]');
      if (fileEl) {
        e.preventDefault();
        e.stopPropagation();
        const oldPath = fileEl.dataset.notePath;
        const dir = oldPath.includes('/') ? oldPath.split('/').slice(0, -1).join('/') : '';
        const stem = oldPath.split('/').pop().replace(/\.md$/i, '');
        startInlineRename(fileEl, stem, async (val) => {
          const target = dir ? `${dir}/${val}.md` : `${val}.md`;
          await renameNote(oldPath, target);
        });
        return;
      }
      const folderHdr = e.target.closest('.tree-folder-hdr[data-folder-path]');
      if (folderHdr) {
        e.preventDefault();
        e.stopPropagation();
        const oldFolder = folderHdr.dataset.folderPath;
        const seg = oldFolder.split('/').pop();
        startInlineRename(folderHdr, seg, async (val) => {
          await renameFolder(oldFolder, val);
        });
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'F2' || !activeNotePath || activeNotePath === '__new_tab__') return;
      const active = document.activeElement;
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return;
      const row = Array.from(fileTreeEl?.querySelectorAll('.tree-file[data-note-path]') || []).find(
        (el) => el.dataset.notePath === activeNotePath
      );
      if (!row) return;
      e.preventDefault();
      const oldPath = activeNotePath;
      const dir = oldPath.includes('/') ? oldPath.split('/').slice(0, -1).join('/') : '';
      const stem = oldPath.split('/').pop().replace(/\.md$/i, '');
      startInlineRename(row, stem, async (val) => {
        await renameNote(oldPath, dir ? `${dir}/${val}.md` : `${val}.md`);
      });
    });

    const clearTreeDragMarks = () => {
      fileTreeEl?.classList.remove('drag-over-root');
      fileTreeEl?.querySelectorAll('.drag-over').forEach((el) => el.classList.remove('drag-over'));
    };
    fileTreeEl?.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types?.includes?.('text/obsidian-path')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      clearTreeDragMarks();
      const folderHdr = e.target.closest('.tree-folder-hdr[data-folder-path]');
      if (folderHdr) folderHdr.classList.add('drag-over');
      else fileTreeEl.classList.add('drag-over-root');
    });
    fileTreeEl?.addEventListener('dragleave', (e) => {
      if (e.target === fileTreeEl) clearTreeDragMarks();
    });
    fileTreeEl?.addEventListener('drop', async (e) => {
      const fromPath = e.dataTransfer?.getData?.('text/obsidian-path');
      clearTreeDragMarks();
      if (!fromPath || !fromPath.endsWith('.md')) return;
      e.preventDefault();
      const folderHdr = e.target.closest('.tree-folder-hdr[data-folder-path]');
      const fileName = fromPath.split('/').pop();
      const toPath = folderHdr ? `${folderHdr.dataset.folderPath}/${fileName}` : fileName;
      if (toPath === fromPath) return;
      await renameNote(fromPath, toPath);
    });

    document.getElementById('search-results-box')?.addEventListener('click', (e) => {
      const hit = e.target.closest('.search-hit[data-note-path]');
      if (hit) {
        openNote(hit.dataset.notePath);
        switchView('notes');
      }
    });

    document.getElementById('tags-list')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-tag-filter]');
      if (chip) searchByTag(chip.dataset.tagFilter);
    });

    document.getElementById('tabs-bar')?.addEventListener('click', (e) => {
      if (e.target.closest('#btn-tab-new')) {
        openNewTabScreen();
        return;
      }
      const closeBtn = e.target.closest('[data-close-tab]');
      if (closeBtn) {
        e.stopPropagation();
        const p = closeBtn.dataset.closeTab;
        openTabs = openTabs.filter((t) => t !== p);
        if (activeNotePath === p) {
          activeNotePath = openTabs[openTabs.length - 1] || null;
          if (activeNotePath === NEW_TAB_PATH) openNewTabScreen();
          else if (activeNotePath) openNote(activeNotePath);
          else {
            document.getElementById('new-tab-screen')?.classList.add('hidden');
            window.ObsEditor.loadDocument(null);
          }
        }
        renderTabs();
        return;
      }
      const tab = e.target.closest('.tab-item[data-tab-path]');
      if (tab) {
        const tp = tab.dataset.tabPath;
        if (tp === NEW_TAB_PATH) {
          openNewTabScreen();
          return;
        }
        if (e.altKey || e.ctrlKey || e.metaKey) {
          window.ObsSplit?.openInSplit?.(tp);
          return;
        }
        openNote(tp);
      }
    });

    document.getElementById('new-tab-screen')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-nt-act]');
      if (!btn) return;
      const act = btn.dataset.ntAct;
      if (act === 'new-note') promptNewNote();
      else if (act === 'daily') openDailyNote();
      else if (act === 'today') switchView('today');
      else if (act === 'calendar') switchView('calendar');
      else if (act === 'database') switchView('database');
      else if (act === 'graph') switchView('graph');
      else if (act === 'canvas') switchView('canvas');
      else if (act === 'search') openQuickSwitcher();
    });

    document.getElementById('sidebar-search-input')?.addEventListener('input', (e) => {
      runSidebarSearch(e.target.value);
    });

    document.getElementById('btn-quick-switcher')?.addEventListener('click', openQuickSwitcher);
    document.getElementById('btn-mobile-search')?.addEventListener('click', openQuickSwitcher);

    // Backdrop click closes any modal
    document.querySelectorAll('.modal').forEach((m) => {
      m.addEventListener('click', (e) => {
        if (e.target === m) m.classList.add('hidden');
      });
    });

    document.getElementById('switcher-input')?.addEventListener('input', (e) => renderSwitcherList(e.target.value));
    document.getElementById('switcher-input')?.addEventListener('keydown', (e) => {
      const items = Array.from(document.querySelectorAll('#switcher-list .switcher-item'));
      const curIdx = items.findIndex((el) => el.classList.contains('active'));
      if (e.key === 'ArrowDown' && items.length > 0) {
        e.preventDefault();
        items.forEach((el) => el.classList.remove('active'));
        const next = items[(curIdx + 1) % items.length];
        next.classList.add('active');
        next.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'ArrowUp' && items.length > 0) {
        e.preventDefault();
        items.forEach((el) => el.classList.remove('active'));
        const prev = items[(curIdx - 1 + items.length) % items.length];
        prev.classList.add('active');
        prev.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const active = items[curIdx] || items[0];
        if (active) active.click();
      }
    });
    document.getElementById('switcher-list')?.addEventListener('click', (e) => {
      const item = e.target.closest('.switcher-item');
      if (!item) return;
      document.getElementById('modal-switcher').classList.add('hidden');
      if (item.dataset.swPath) {
        openNote(item.dataset.swPath);
        switchView('notes');
      } else if (item.dataset.swCreate) {
        createOrOpenWikilink(item.dataset.swCreate);
        switchView('notes');
      } else if (item.dataset.swCmd) {
        const cmd = item.dataset.swCmd;
        if (cmd === 'cmd:daily') openDailyNote();
        else if (cmd === 'cmd:calendar') switchView('calendar');
        else if (cmd === 'cmd:plan') {
          switchView('calendar');
          document.getElementById('btn-plan-self')?.click();
        } else if (cmd === 'cmd:graph') switchView('graph');
        else if (cmd === 'cmd:database') switchView('database');
        else if (cmd === 'cmd:sync') switchView('sync');
        else if (cmd === 'cmd:theme') document.getElementById('btn-theme-toggle')?.click();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const openModals = document.querySelectorAll('.modal:not(.hidden)');
        if (openModals.length > 0) {
          openModals.forEach((m) => m.classList.add('hidden'));
          return;
        }
        const settingsEl = document.getElementById('view-sync');
        if (settingsEl && !settingsEl.classList.contains('hidden')) {
          if (window.innerWidth <= 860 && settingsEl.dataset.mobPage === 'detail') {
            setSettingsMobPage('index');
          } else {
            closeSettingsModal();
          }
          return;
        }
        closeAllPopovers();
        closeMobSbPopovers();
        closeMobInspPopovers();
        closeMobileOverlays();
        return;
      }
      if (e.altKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        document.getElementById('btn-zen-mode')?.click();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openQuickSwitcher();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        promptNewNote();
      } else if ((e.ctrlKey || e.metaKey) && e.key === '\\') {
        e.preventDefault();
        toggleDesktopSidebar();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        window.ObsEditor.saveCurrent(false);
      } else if ((e.ctrlKey || e.metaKey) && e.key === '1') {
        e.preventDefault();
        switchView('notes');
      } else if ((e.ctrlKey || e.metaKey) && e.key === '2') {
        e.preventDefault();
        switchView('calendar');
      } else if ((e.ctrlKey || e.metaKey) && e.key === '3') {
        e.preventDefault();
        switchView('graph');
      } else if ((e.ctrlKey || e.metaKey) && e.key === '4') {
        e.preventDefault();
        switchView('database');
      }
    });

    // Trash Modal
    const openTrashModal = async () => {
      const modal = document.getElementById('modal-trash');
      const list = document.getElementById('trash-list');
      modal?.classList.remove('hidden');
      let items = [];
      try {
        items = await window.ObsSync.apiFetch('/api/trash');
      } catch {
        items = (await window.ObsDB.getMeta('local_trash', [])) || [];
      }
      if (!items || items.length === 0) {
        list.innerHTML = '<div class="muted">Корзина пуста</div>';
        return;
      }
      list.innerHTML = items
        .map((it) => {
          const dt = new Date(it.deleted_at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
          return `
            <div class="fr-event-row">
              <div style="min-width:0;overflow:hidden;">
                <strong>${window.ObsMarkdown.escHtml(it.original_path)}</strong>
                <div class="muted">${dt} • ${window.ObsMarkdown.escHtml(it.preview || '')}</div>
              </div>
              <div class="btn-row" style="margin:0;">
                <button type="button" class="btn small" data-trash-restore="${it.id}">Восстановить</button>
                <button type="button" class="btn small danger" data-trash-del="${it.id}">✕</button>
              </div>
            </div>`;
        })
        .join('');
    };
    document.getElementById('btn-open-trash')?.addEventListener('click', openTrashModal);
    document.getElementById('btn-close-trash-modal')?.addEventListener('click', () => document.getElementById('modal-trash')?.classList.add('hidden'));
    document.getElementById('btn-close-trash-2')?.addEventListener('click', () => document.getElementById('modal-trash')?.classList.add('hidden'));
    document.getElementById('btn-empty-trash')?.addEventListener('click', async () => {
      if (!confirm('Очистить корзину навсегда?')) return;
      try {
        await window.ObsSync.apiFetch('/api/trash/empty', { method: 'POST' });
      } catch {
        await window.ObsDB.setMeta('local_trash', []);
      }
      await openTrashModal();
    });
    document.getElementById('trash-list')?.addEventListener('click', async (e) => {
      const rest = e.target.closest('[data-trash-restore]');
      if (rest) {
        const tid = rest.dataset.trashRestore;
        try {
          await window.ObsSync.apiFetch('/api/trash/restore', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: tid })
          });
          await reloadAll();
        } catch {
          const trash = (await window.ObsDB.getMeta('local_trash', [])) || [];
          const found = trash.find((x) => x.id === tid);
          if (found) {
            await createAndOpenNote(found.original_path, found.content || '');
            await window.ObsDB.setMeta('local_trash', trash.filter((x) => x.id !== tid));
          }
        }
        await openTrashModal();
        showToast('Заметка восстановлена из корзины');
        return;
      }
      const del = e.target.closest('[data-trash-del]');
      if (del) {
        const tid = del.dataset.trashDel;
        try {
          await window.ObsSync.apiFetch('/api/trash/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: tid })
          });
        } catch {
          const trash = (await window.ObsDB.getMeta('local_trash', [])) || [];
          await window.ObsDB.setMeta('local_trash', trash.filter((x) => x.id !== tid));
        }
        await openTrashModal();
      }
    });

    // PIN Login / Guest Unlock Modal
    const doPinLogin = async () => {
      const pin = document.getElementById('login-pin-input')?.value || '';
      const errEl = document.getElementById('login-pin-err');
      try {
        await window.ObsSync.apiFetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin })
        });
        document.getElementById('modal-pin-login')?.classList.add('hidden');
        document.body.classList.remove('guest-mode');
        document.getElementById('guest-banner')?.classList.add('hidden');
        await reloadAll();
        initSse();
        showToast('Доступ владельца открыт');
      } catch (err) {
        if (errEl) errEl.textContent = err.message || 'Неверный PIN-код';
      }
    };
    document.getElementById('btn-guest-unlock')?.addEventListener('click', () => {
      document.getElementById('modal-pin-login')?.classList.remove('hidden');
      document.getElementById('login-pin-input')?.focus();
    });
    document.getElementById('btn-close-pin-modal')?.addEventListener('click', () => document.getElementById('modal-pin-login')?.classList.add('hidden'));
    document.getElementById('btn-submit-pin')?.addEventListener('click', doPinLogin);
    document.getElementById('login-pin-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doPinLogin();
    });

    window.addEventListener('online', () => {
      window.ObsSync.refreshConnectionPill?.();
      if (window.ObsSync.isServerlessMode?.()) {
        window.ObsGDrive?.syncNow?.({ quiet: true });
      } else {
        window.ObsSync.syncWithServer();
      }
    });
  }

  async function seedStarterServerlessData() {
    const today = new Date().toISOString().slice(0, 10);
    const existingFriends = await window.ObsDB.getAllFriends();
    if (existingFriends.length === 0) {
      await window.ObsDB.putFriend({
        id: 'me',
        name: 'Я (Мои планы)',
        is_self: true,
        color: '#8b5cf6',
        emoji: 'Я',
        group: 'Личное',
        work_label: 'Личные события и планы',
        rules: [],
        events: [],
        ics_urls: [],
        updated_at: Date.now()
      });
    }

    const welcomeContent = [
      '---',
      'tags: [welcome, guide]',
      'status: Готово',
      `date: ${today}`,
      '---',
      '',
      '# Добро пожаловать в Tempo',
      '',
      'Вы работаете в автономном облачном режиме (без сервера на ПК). Все заметки и графики друзей сохраняются локально в браузере и синхронизируются с вашим **Google Диском**.',
      '',
      '## Быстрый старт',
      '- [ ] Откройте вкладку **Синхр** и подключите свой **Google Диск** (или GitHub)',
      `- [ ] Загляните в сегодняшнюю заметку [[Daily/${today}]]`,
      '- [ ] Добавьте графики работы друзей во вкладке **Календарь**',
      ''
    ].join('\n');

    const dailyContent = [
      '---',
      'tags: [daily]',
      `date: ${today}`,
      'status: План',
      '---',
      '',
      `# План на ${today}`,
      '',
      '## Задачи на сегодня',
      '- [ ] Подключить синхронизацию с Google Диском',
      ''
    ].join('\n');

    for (const [path, content] of [
      ['Добро пожаловать.md', welcomeContent],
      [`Daily/${today}.md`, dailyContent]
    ]) {
      const meta = window.ObsMarkdown.extractLocalMeta(path, content);
      await window.ObsDB.putNote({ meta, content, backlinks: [], outgoing_links: [] });
    }
  }

  async function init() {
    window.ObsIcons.hydrate();
    initTheme();
    registerServiceWorker();
    await window.ObsDB.loadOfflineMediaCache();
    const gdCallback = window.ObsGDrive?.consumeRedirectCallback?.() || { handled: false };
    bindEvents();
    window.ObsEditor.bindEvents();
    window.ObsSplit?.bindEvents?.();
    window.ObsGraph.bindEvents();
    window.ObsCanvas?.bindEvents?.();
    window.ObsDatabase.bindEvents();
    window.ObsCalendar.bindEvents();
    window.ObsToday?.bindEvents?.();
    window.ObsSync.bindEvents();
    window.ObsGDrive?.bindEvents?.();
    window.ObsCrypto?.bindEvents?.();
    window.ObsUpdater?.bindEvents?.();

    const isServerless = await window.ObsSync.detectBackendMode();
    if (isServerless) {
      document.body.classList.add('serverless-mode');
      window.ObsSync.refreshConnectionPill();
      await reloadFromCache(true);

      if (gdCallback.authorized || (window.ObsGDrive?.isAuthorized?.() && window.ObsGDrive?.loadConfig?.().autoSync)) {
        await window.ObsGDrive.syncNow({ quiet: !gdCallback.authorized });
      }
      if (notesMeta.length === 0) {
        await seedStarterServerlessData();
        await reloadFromCache(true);
      }
      await window.ObsCalendar.refreshData();
      await window.ObsSync.refreshPendingBadge();
      if (gdCallback.error) {
        showToast(`Вход в Google отменён: ${gdCallback.error}`);
      } else if (gdCallback.needsInteractiveSignIn) {
        openSettingsTab('sync');
        openSettingsModal('detail');
        showToast('Нажмите «Войти через Google Диск», чтобы обновить сессию');
      } else if (gdCallback.setupApplied) {
        openSettingsTab('sync');
        openSettingsModal('detail');
        window.ObsGDrive?.renderDriveUi?.();
        showToast('Настройки Google Диска применены — нажмите «Войти»');
      }
      return;
    }

    // Check auth/share session role on local/tunneled Rust server
    let role = 'owner';
    try {
      const sess = await window.ObsSync.apiFetch('/api/auth/session');
      role = sess.role || 'owner';
    } catch {}

    if (role === 'locked') {
      document.getElementById('modal-pin-login')?.classList.remove('hidden');
      document.getElementById('login-pin-input')?.focus();
      return;
    }

    if (role === 'guest') {
      document.body.classList.add('guest-mode');
      document.getElementById('guest-banner')?.classList.remove('hidden');
      switchView('calendar');
      initSse();
      return;
    }

    await reloadAll();
    initSse();
  }

function initTauriWindowControls() {
    const isTauri = Boolean(window.__TAURI__ || window.__TAURI_INTERNALS__);
    if (!isTauri) return;
    document.body.classList.add('tauri-app');
    const controls = document.getElementById('win-controls');
    if (controls) controls.classList.remove('hidden');

    const appWin = window.__TAURI__?.window?.getCurrentWindow?.();
    if (!appWin) return;

    const minBtn = document.getElementById('win-btn-min');
    const maxBtn = document.getElementById('win-btn-max');
    const closeBtn = document.getElementById('win-btn-close');

    const syncMaxIcon = async () => {
      if (!maxBtn) return;
      try {
        const maximized = await appWin.isMaximized();
        maxBtn.title = maximized ? 'Восстановить' : 'Развернуть';
        maxBtn.innerHTML = maximized
          ? '<svg width="10" height="10" viewBox="0 0 10 10"><path d="M2.5 2.5v-2h7v7h-2M0.5 2.5h7v7h-7z" fill="none" stroke="currentColor" stroke-width="1"/></svg>'
          : '<svg width="10" height="10" viewBox="0 0 10 10"><rect x="0.5" y="0.5" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1"/></svg>';
      } catch {}
    };

    minBtn?.addEventListener('click', () => appWin.minimize());
    maxBtn?.addEventListener('click', async () => {
      await appWin.toggleMaximize();
      syncMaxIcon();
    });
    closeBtn?.addEventListener('click', () => appWin.close());
    appWin.onResized?.(() => syncMaxIcon());
    syncMaxIcon();

    const dragBarSelector = '.tabs-bar, .sidebar-header, .inspector-tabs, .view-header, .app-ribbon';
    document.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.detail === 2) return;
      const bar = e.target.closest(dragBarSelector);
      if (!bar) return;
      if (e.target.closest('button, input, select, a, .tab-item, .win-controls, .popover-menu')) return;
      appWin.startDragging?.();
    });
    document.addEventListener('dblclick', (e) => {
      const bar = e.target.closest(dragBarSelector);
      if (!bar) return;
      if (e.target.closest('button, input, select, a, .tab-item, .win-controls, .popover-menu')) return;
      appWin.toggleMaximize?.();
    });
  }

  window.addEventListener('DOMContentLoaded', () => {
    initTauriWindowControls();
    init();
  });

  return {
    showToast,
    switchView,
    openSettingsTab,
    openNote,
    fetchNoteDoc,
    createAndOpenNote,
    createOrOpenWikilink,
    deleteNote,
    renameNote,
    searchByTag,
    refreshMetadataOnly,
    reorderTabs: (fromPath, toPath) => {
      const fi = openTabs.indexOf(fromPath);
      const ti = openTabs.indexOf(toPath);
      if (fi === -1 || ti === -1 || fi === ti) return;
      const [moved] = openTabs.splice(fi, 1);
      openTabs.splice(ti, 0, moved);
      renderTabs();
    },
    reloadAll,
    reloadFromCache,
    closeMobileSidebar,
    expandTemplateVars,
    toggleBookmark,
    getNotesMetaList: () => notesMeta,
    getNotesDocsMap: () => notesDocsMap,
    indexDoc: indexDocIntoMap,
    getAllTags: () => tagsList
  };
})();
