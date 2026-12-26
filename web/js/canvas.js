window.ObsCanvas = (() => {
  const STORE_KEY = 'tempo_canvases';
  const COLORS = ['#d1d1d1', '#2dd4bf', '#fbbf24', '#f87171', '#4ade80', '#a78bfa'];

  let boards = [];
  let activeBoardId = null;
  let tool = 'select'; // select | hand | rect | ellipse | diamond | arrow | line | pen | text | note
  let strokeColor = '#2dd4bf';
  let strokeWidth = 2;
  let fillEnabled = true;
  let sketchMode = true;

  let view = { x: 0, y: 0, zoom: 1 };
  let selectedId = null;
  let undoStack = [];
  let redoStack = [];
  const MAX_HISTORY = 60;

  let interaction = null; // { mode: 'pan'|'draw'|'move'|'resize', ... }
  let spaceDown = false;
  let stageEl = null;
  let svgEl = null;
  let worldEl = null;
  let initialized = false;
  let saveTimer = null;

  function uid() {
    return `el_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function hashNum(seed) {
    let h = 2166136261;
    const s = String(seed || 'x');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return ((h >>> 0) % 1000) / 1000 - 0.5;
  }

  function getActiveBoard() {
    return boards.find((b) => b.id === activeBoardId) || boards[0] || null;
  }

  async function loadBoards() {
    try {
      const saved = await window.ObsDB.getMeta(STORE_KEY, null);
      if (Array.isArray(saved) && saved.length > 0) {
        boards = saved;
      } else {
        boards = [{ id: `cv_${Date.now().toString(36)}`, name: 'Холст 1', elements: [], updatedAt: Date.now() }];
      }
    } catch {
      boards = [{ id: `cv_${Date.now().toString(36)}`, name: 'Холст 1', elements: [], updatedAt: Date.now() }];
    }
    if (!boards.some((b) => b.id === activeBoardId)) activeBoardId = boards[0].id;
  }

  function scheduleSave() {
    const b = getActiveBoard();
    if (b) b.updatedAt = Date.now();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        await window.ObsDB.setMeta(STORE_KEY, boards);
      } catch {}
    }, 180);
  }

  function pushHistory() {
    const b = getActiveBoard();
    if (!b) return;
    undoStack.push(JSON.stringify(b.elements));
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    redoStack = [];
  }

  function undo() {
    const b = getActiveBoard();
    if (!b || undoStack.length === 0) return false;
    redoStack.push(JSON.stringify(b.elements));
    b.elements = JSON.parse(undoStack.pop());
    selectedId = null;
    render();
    scheduleSave();
    return true;
  }

  function redo() {
    const b = getActiveBoard();
    if (!b || redoStack.length === 0) return false;
    undoStack.push(JSON.stringify(b.elements));
    b.elements = JSON.parse(redoStack.pop());
    selectedId = null;
    render();
    scheduleSave();
    return true;
  }

  function clientToWorld(cx, cy) {
    const r = stageEl.getBoundingClientRect();
    return {
      x: (cx - r.left - view.x) / view.zoom,
      y: (cy - r.top - view.y) / view.zoom
    };
  }

  function sketchLinePath(x1, y1, x2, y2, seed) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const amp = Math.min(2.6, Math.max(0.7, len * 0.012));
    const j1 = hashNum(`${seed}_1`) * amp;
    const j2 = hashNum(`${seed}_2`) * amp;
    const mx = (x1 + x2) / 2 + nx * j1;
    const my = (y1 + y2) / 2 + ny * j1;
    const ex = x2 + nx * j2 * 0.5;
    const ey = y2 + ny * j2 * 0.5;
    return `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`;
  }

  function smoothPenPath(pts) {
    if (!pts || pts.length === 0) return '';
    if (pts.length === 1) return `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)} l 0.1 0.1`;
    let d = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2;
      const my = (pts[i][1] + pts[i + 1][1]) / 2;
      d += ` Q ${pts[i][0].toFixed(1)} ${pts[i][1].toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
    }
    const last = pts[pts.length - 1];
    d += ` L ${last[0].toFixed(1)} ${last[1].toFixed(1)}`;
    return d;
  }

  function getElBounds(el) {
    if (el.type === 'pen') {
      const pts = el.points || [];
      if (!pts.length) return { x: 0, y: 0, w: 0, h: 0 };
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const [px, py] of pts) {
        if (px < minX) minX = px;
        if (py < minY) minY = py;
        if (px > maxX) maxX = px;
        if (py > maxY) maxY = py;
      }
      return { x: minX - 6, y: minY - 6, w: maxX - minX + 12, h: maxY - minY + 12 };
    }
    if (el.type === 'line' || el.type === 'arrow') {
      const x = Math.min(el.x, el.x2);
      const y = Math.min(el.y, el.y2);
      return { x, y, w: Math.abs(el.x2 - el.x), h: Math.abs(el.y2 - el.y) };
    }
    if (el.type === 'text') {
      const lines = String(el.text || 'Текст').split('\n');
      const maxLen = Math.max(...lines.map((l) => l.length), 3);
      return { x: el.x, y: el.y, w: Math.max(60, maxLen * 9.2 + 12), h: Math.max(28, lines.length * 22 + 8) };
    }
    const x = el.w < 0 ? el.x + el.w : el.x;
    const y = el.h < 0 ? el.y + el.h : el.y;
    return { x, y, w: Math.abs(el.w || 0), h: Math.abs(el.h || 0) };
  }

  function hexToFill(hex, alpha = 0.14) {
    const clean = String(hex || '#2dd4bf').replace('#', '');
    if (clean.length !== 6) return 'rgba(45,212,191,0.14)';
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  function renderElementSvg(el, isSelected) {
    const sw = el.strokeWidth || 2;
    const col = el.color || '#d1d1d1';
    const fill = el.fill ? hexToFill(col, 0.14) : 'none';
    const sk = el.sketch !== false;
    const b = getElBounds(el);
    let inner = '';

    if (el.type === 'rect') {
      if (sk) {
        const d1 = sketchLinePath(b.x, b.y, b.x + b.w, b.y, `${el.id}t`);
        const d2 = sketchLinePath(b.x + b.w, b.y, b.x + b.w, b.y + b.h, `${el.id}r`);
        const d3 = sketchLinePath(b.x + b.w, b.y + b.h, b.x, b.y + b.h, `${el.id}b`);
        const d4 = sketchLinePath(b.x, b.y + b.h, b.x, b.y, `${el.id}l`);
        inner = `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="6" fill="${fill}" stroke="none"/>
                 <path d="${d1} ${d2} ${d3} ${d4}" fill="none" stroke="${col}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`;
      } else {
        inner = `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="6" fill="${fill}" stroke="${col}" stroke-width="${sw}"/>`;
      }
      if (el.text) {
        inner += renderCenteredLabel(b, el.text, '#e6e6e8');
      }
    } else if (el.type === 'ellipse') {
      const cx = b.x + b.w / 2;
      const cy = b.y + b.h / 2;
      const rx = Math.max(1, b.w / 2);
      const ry = Math.max(1, b.h / 2);
      inner = `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${fill}" stroke="${col}" stroke-width="${sw}"/>`;
      if (sk) {
        const ox = hashNum(`${el.id}ex`) * 3;
        const oy = hashNum(`${el.id}ey`) * 3;
        inner += `<ellipse cx="${cx + ox}" cy="${cy + oy}" rx="${Math.max(1, rx - 1)}" ry="${Math.max(1, ry + 1)}" fill="none" stroke="${col}" stroke-width="${Math.max(1, sw * 0.65)}" opacity="0.6"/>`;
      }
      if (el.text) inner += renderCenteredLabel(b, el.text, '#e6e6e8');
    } else if (el.type === 'diamond') {
      const mx = b.x + b.w / 2;
      const my = b.y + b.h / 2;
      const pts = `${mx},${b.y} ${b.x + b.w},${my} ${mx},${b.y + b.h} ${b.x},${my}`;
      if (sk) {
        const d1 = sketchLinePath(mx, b.y, b.x + b.w, my, `${el.id}1`);
        const d2 = sketchLinePath(b.x + b.w, my, mx, b.y + b.h, `${el.id}2`);
        const d3 = sketchLinePath(mx, b.y + b.h, b.x, my, `${el.id}3`);
        const d4 = sketchLinePath(b.x, my, mx, b.y, `${el.id}4`);
        inner = `<polygon points="${pts}" fill="${fill}" stroke="none"/>
                 <path d="${d1} ${d2} ${d3} ${d4}" fill="none" stroke="${col}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`;
      } else {
        inner = `<polygon points="${pts}" fill="${fill}" stroke="${col}" stroke-width="${sw}" stroke-linejoin="round"/>`;
      }
      if (el.text) inner += renderCenteredLabel(b, el.text, '#e6e6e8');
    } else if (el.type === 'line' || el.type === 'arrow') {
      const d = sk
        ? sketchLinePath(el.x, el.y, el.x2, el.y2, el.id)
        : `M ${el.x} ${el.y} L ${el.x2} ${el.y2}`;
      inner = `<path d="${d}" fill="none" stroke="transparent" stroke-width="${Math.max(14, sw * 4)}"/>
               <path d="${d}" fill="none" stroke="${col}" stroke-width="${sw}" stroke-linecap="round"/>`;
      if (el.type === 'arrow') {
        const ang = Math.atan2(el.y2 - el.y, el.x2 - el.x);
        const hl = 10 + sw * 1.4;
        const ax1 = el.x2 - hl * Math.cos(ang - 0.44);
        const ay1 = el.y2 - hl * Math.sin(ang - 0.44);
        const ax2 = el.x2 - hl * Math.cos(ang + 0.44);
        const ay2 = el.y2 - hl * Math.sin(ang + 0.44);
        inner += `<path d="M ${ax1.toFixed(1)} ${ay1.toFixed(1)} L ${el.x2.toFixed(1)} ${el.y2.toFixed(1)} L ${ax2.toFixed(1)} ${ay2.toFixed(1)}" fill="none" stroke="${col}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`;
      }
    } else if (el.type === 'pen') {
      const d = smoothPenPath(el.points || []);
      inner = `<path d="${d}" fill="none" stroke="transparent" stroke-width="${Math.max(14, sw * 4)}"/>
               <path d="${d}" fill="none" stroke="${col}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`;
    } else if (el.type === 'text') {
      const lines = String(el.text || 'Текст').split('\n');
      const fontSize = el.fontSize || 16;
      const tspans = lines
        .map((line, i) => `<tspan x="${el.x + 4}" dy="${i === 0 ? 0 : fontSize * 1.35}">${esc(line || ' ')}</tspan>`)
        .join('');
      inner = `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="transparent"/>
               <text x="${el.x + 4}" y="${el.y + fontSize + 2}" fill="${col}" font-size="${fontSize}" font-family="Inter, -apple-system, Segoe UI, sans-serif">${tspans}</text>`;
    } else if (el.type === 'note') {
      const isLight = document.documentElement.getAttribute('data-theme') === 'light';
      const cardBg = isLight ? '#ffffff' : '#2e2e2e';
      const titleColor = isLight ? '#111827' : '#f0f0f2';
      const subColor = isLight ? '#6b7280' : '#9ca3af';
      const snippetLines = String(el.snippet || '').slice(0, 120).split('\n').slice(0, 3);
      const t = esc(el.title || el.notePath || 'Заметка');
      inner = `
        <rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="10" fill="${cardBg}" stroke="${col}" stroke-width="${isSelected ? 2 : 1.4}"/>
        <rect x="${b.x}" y="${b.y}" width="${b.w}" height="32" rx="10" fill="${hexToFill(col, 0.16)}"/>
        <text x="${b.x + 12}" y="${b.y + 21}" fill="${titleColor}" font-size="13" font-weight="600" font-family="Inter, -apple-system, Segoe UI, sans-serif">${t.length > 28 ? `${t.slice(0, 27)}…` : t}</text>
        ${snippetLines
          .map((ln, idx) => `<text x="${b.x + 12}" y="${b.y + 52 + idx * 17}" fill="${subColor}" font-size="11.5" font-family="Inter, -apple-system, Segoe UI, sans-serif">${esc(ln.slice(0, 34))}</text>`)
          .join('')}
        <text x="${b.x + 12}" y="${b.y + b.h - 10}" fill="${col}" font-size="10.5" font-family="Inter, -apple-system, Segoe UI, sans-serif">Двойной клик — открыть заметку</text>`;
    }

    let selOverlay = '';
    if (isSelected) {
      const pad = 5;
      selOverlay = `<rect x="${b.x - pad}" y="${b.y - pad}" width="${Math.max(10, b.w + pad * 2)}" height="${Math.max(10, b.h + pad * 2)}" fill="none" stroke="#2dd4bf" stroke-width="1.2" stroke-dasharray="4 3" pointer-events="none"/>`;
      if (['rect', 'ellipse', 'diamond', 'note'].includes(el.type)) {
        const hs = [
          ['nw', b.x - pad, b.y - pad],
          ['ne', b.x + b.w + pad, b.y - pad],
          ['sw', b.x - pad, b.y + b.h + pad],
          ['se', b.x + b.w + pad, b.y + b.h + pad]
        ];
        selOverlay += hs
          .map(([pos, hx, hy]) => `<rect class="cv-handle" data-handle="${pos}" data-el-id="${el.id}" x="${hx - 4.5}" y="${hy - 4.5}" width="9" height="9" rx="2" fill="#212121" stroke="#2dd4bf" stroke-width="1.5"/>`)
          .join('');
      }
    }

    return `<g class="cv-el" data-el-id="${el.id}">${inner}${selOverlay}</g>`;
  }

  function renderCenteredLabel(b, text, color) {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const textCol = isLight ? '#18181b' : color;
    const lines = String(text).split('\n').slice(0, 4);
    const lineH = 18;
    const startY = b.y + b.h / 2 - ((lines.length - 1) * lineH) / 2 + 5;
    return lines
      .map((ln, i) => `<text x="${b.x + b.w / 2}" y="${startY + i * lineH}" text-anchor="middle" fill="${textCol}" font-size="13.5" font-weight="500" font-family="Inter, -apple-system, Segoe UI, sans-serif" pointer-events="none">${esc(ln)}</text>`)
      .join('');
  }

  function renderBoardControls() {
    const sel = document.getElementById('canvas-board-select');
    if (sel) {
      sel.innerHTML = boards
        .map((b) => `<option value="${esc(b.id)}" ${b.id === activeBoardId ? 'selected' : ''}>${esc(b.name)}</option>`)
        .join('');
    }
    const nameInp = document.getElementById('canvas-board-name');
    const cur = getActiveBoard();
    if (nameInp && document.activeElement !== nameInp) {
      nameInp.value = cur?.name || '';
    }
    const zoomLbl = document.getElementById('canvas-zoom-label');
    if (zoomLbl) zoomLbl.textContent = `${Math.round(view.zoom * 100)}%`;
  }

  function render() {
    if (!worldEl || !stageEl) return;
    const b = getActiveBoard();
    worldEl.setAttribute('transform', `translate(${view.x.toFixed(1)}, ${view.y.toFixed(1)}) scale(${view.zoom.toFixed(3)})`);
    worldEl.innerHTML = (b?.elements || []).map((el) => renderElementSvg(el, el.id === selectedId)).join('');

    const gridSize = 24 * view.zoom;
    stageEl.style.backgroundSize = `${gridSize}px ${gridSize}px`;
    stageEl.style.backgroundPosition = `${view.x % gridSize}px ${view.y % gridSize}px`;
    renderBoardControls();

    const dupBtn = document.getElementById('btn-cv-duplicate');
    const delBtn = document.getElementById('btn-cv-delete');
    if (dupBtn) dupBtn.disabled = !selectedId;
    if (delBtn) delBtn.disabled = !selectedId;
  }

  function setTool(nextTool) {
    tool = nextTool;
    if (stageEl) stageEl.dataset.tool = tool;
    document.querySelectorAll('[data-cv-tool]').forEach((b) => {
      b.classList.toggle('active', b.dataset.cvTool === tool);
    });
    if (tool === 'note') openNotePicker();
    else closeNotePicker();
  }

  function openNotePicker() {
    const picker = document.getElementById('canvas-note-picker');
    const list = document.getElementById('canvas-note-picker-list');
    const search = document.getElementById('canvas-note-picker-search');
    if (!picker || !list) return;
    const renderList = (q = '') => {
      const notes = (window.ObsApp?.getNotesMetaList?.() || []).filter(
        (n) => !q || n.title.toLowerCase().includes(q) || n.path.toLowerCase().includes(q)
      );
      if (notes.length === 0) {
        list.innerHTML = '<div class="muted" style="padding:8px;">Заметок не найдено</div>';
        return;
      }
      list.innerHTML = notes
        .slice(0, 20)
        .map((n) => `<button type="button" class="ac-item" data-cv-pick-note="${esc(n.path)}"><span>${esc(n.title)}</span><span class="muted">${esc(n.folder || '/')}</span></button>`)
        .join('');
    };
    renderList('');
    picker.classList.remove('hidden');
    if (search) {
      search.value = '';
      search.oninput = () => renderList(search.value.trim().toLowerCase());
      search.focus();
    }
  }

  function closeNotePicker() {
    document.getElementById('canvas-note-picker')?.classList.add('hidden');
  }

  async function addNoteCard(notePath) {
    const b = getActiveBoard();
    if (!b || !stageEl) return;
    const doc = (await window.ObsDB.getNote(notePath)) || (await window.ObsApp?.fetchNoteDoc?.(notePath));
    const title = doc?.meta?.title || notePath.split('/').pop().replace(/\.md$/i, '');
    const snippet = String(doc?.content || '').replace(/^---[\s\S]*?---\s*/, '').replace(/^#+\s*/gm, '').trim();
    const r = stageEl.getBoundingClientRect();
    const center = clientToWorld(r.left + r.width / 2, r.top + r.height / 2);
    pushHistory();
    const card = {
      id: uid(),
      type: 'note',
      x: Math.round(center.x - 120),
      y: Math.round(center.y - 68),
      w: 240,
      h: 136,
      color: strokeColor,
      notePath,
      title,
      snippet
    };
    b.elements.push(card);
    selectedId = card.id;
    closeNotePicker();
    setTool('select');
    render();
    scheduleSave();
  }

  function openInlineTextEditor(el, isNewText = false) {
    const b = getActiveBoard();
    if (!b || !stageEl) return;
    const bounds = getElBounds(el);
    const r = stageEl.getBoundingClientRect();
    const sx = bounds.x * view.zoom + view.x;
    const sy = bounds.y * view.zoom + view.y;
    const ta = document.createElement('textarea');
    ta.className = 'cv-inline-editor';
    ta.value = el.text || '';
    ta.style.left = `${Math.max(8, Math.min(r.width - 180, sx))}px`;
    ta.style.top = `${Math.max(8, Math.min(r.height - 80, sy))}px`;
    ta.style.width = `${Math.max(150, bounds.w * view.zoom)}px`;
    ta.style.height = `${Math.max(46, bounds.h * view.zoom)}px`;
    ta.placeholder = el.type === 'text' ? 'Текст… (Esc — отмена)' : 'Подпись фигуры…';
    stageEl.appendChild(ta);
    const createdAt = Date.now();
    requestAnimationFrame(() => {
      ta.focus();
      if (el.text) ta.select();
    });

    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      const val = ta.value.trim();
      ta.remove();
      if (commit) {
        if (el.type === 'text' && !val && isNewText) {
          b.elements = b.elements.filter((x) => x.id !== el.id);
          if (selectedId === el.id) selectedId = null;
        } else {
          pushHistory();
          el.text = val;
        }
        render();
        scheduleSave();
      } else if (isNewText && el.type === 'text') {
        b.elements = b.elements.filter((x) => x.id !== el.id);
        if (selectedId === el.id) selectedId = null;
        render();
      }
    };
    ta.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    ta.addEventListener('mousedown', (ev) => ev.stopPropagation());
    ta.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
      else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey || el.type !== 'text')) {
        ev.preventDefault();
        finish(true);
      }
    });
    ta.addEventListener('blur', () => {
      if (Date.now() - createdAt < 220) {
        requestAnimationFrame(() => { if (!done) ta.focus(); });
        return;
      }
      finish(true);
    });
  }

  function deleteSelected() {
    const b = getActiveBoard();
    if (!b || !selectedId) return;
    pushHistory();
    b.elements = b.elements.filter((x) => x.id !== selectedId);
    selectedId = null;
    render();
    scheduleSave();
  }

  function duplicateSelected() {
    const b = getActiveBoard();
    if (!b || !selectedId) return;
    const src = b.elements.find((x) => x.id === selectedId);
    if (!src) return;
    pushHistory();
    const copy = JSON.parse(JSON.stringify(src));
    copy.id = uid();
    if (copy.type === 'pen') copy.points = (copy.points || []).map(([px, py]) => [px + 24, py + 24]);
    else if (copy.type === 'line' || copy.type === 'arrow') {
      copy.x += 24; copy.y += 24; copy.x2 += 24; copy.y2 += 24;
    } else {
      copy.x += 24; copy.y += 24;
    }
    b.elements.push(copy);
    selectedId = copy.id;
    render();
    scheduleSave();
  }

  function buildExportSvgString() {
    const b = getActiveBoard();
    const els = b?.elements || [];
    if (els.length === 0) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const el of els) {
      const bn = getElBounds(el);
      minX = Math.min(minX, bn.x);
      minY = Math.min(minY, bn.y);
      maxX = Math.max(maxX, bn.x + bn.w);
      maxY = Math.max(maxY, bn.y + bn.h);
    }
    const pad = 32;
    const vx = Math.floor(minX - pad);
    const vy = Math.floor(minY - pad);
    const vw = Math.max(200, Math.ceil(maxX - minX + pad * 2));
    const vh = Math.max(150, Math.ceil(maxY - minY + pad * 2));
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const bg = isLight ? '#ffffff' : '#262626';
    const body = els.map((el) => renderElementSvg(el, false)).join('');
    return {
      width: vw,
      height: vh,
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${vw}" height="${vh}" viewBox="${vx} ${vy} ${vw} ${vh}"><rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="${bg}"/>${body}</svg>`
    };
  }

  function exportSvg() {
    const exp = buildExportSvgString();
    if (!exp) {
      window.ObsApp?.showToast?.('Холст пустой — нечего экспортировать');
      return;
    }
    const b = getActiveBoard();
    const blob = new Blob([exp.svg], { type: 'image/svg+xml;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(b?.name || 'tempo-canvas').replace(/[\\/:*?"<>|]/g, '-')}.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    window.ObsApp?.showToast?.('Холст сохранён в SVG');
  }

  function exportPng() {
    const exp = buildExportSvgString();
    if (!exp) {
      window.ObsApp?.showToast?.('Холст пустой — нечего экспортировать');
      return;
    }
    const scale = 2;
    const img = new Image();
    const svgBlob = new Blob([exp.svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = exp.width * scale;
      c.height = exp.height * scale;
      const ctx = c.getContext('2d');
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      c.toBlob((png) => {
        if (!png) return;
        const b = getActiveBoard();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(png);
        a.download = `${(b?.name || 'tempo-canvas').replace(/[\\/:*?"<>|]/g, '-')}.png`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1500);
        window.ObsApp?.showToast?.('Холст сохранён в PNG');
      }, 'image/png');
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      window.ObsApp?.showToast?.('Не удалось собрать PNG — попробуйте экспорт в SVG');
    };
    img.src = url;
  }

  function centerView() {
    const b = getActiveBoard();
    if (!stageEl) return;
    const r = stageEl.getBoundingClientRect();
    if (!b || !b.elements?.length) {
      view = { x: r.width / 2, y: r.height / 2, zoom: 1 };
      render();
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const el of b.elements) {
      const bn = getElBounds(el);
      minX = Math.min(minX, bn.x);
      minY = Math.min(minY, bn.y);
      maxX = Math.max(maxX, bn.x + bn.w);
      maxY = Math.max(maxY, bn.y + bn.h);
    }
    const bw = Math.max(80, maxX - minX);
    const bh = Math.max(80, maxY - minY);
    const z = Math.min(1.4, Math.max(0.25, Math.min((r.width - 80) / bw, (r.height - 120) / bh)));
    view.zoom = z;
    view.x = r.width / 2 - ((minX + maxX) / 2) * z;
    view.y = r.height / 2 - ((minY + maxY) / 2) * z;
    render();
  }

  function applyZoom(factor, anchorX = null, anchorY = null) {
    if (!stageEl) return;
    const r = stageEl.getBoundingClientRect();
    const ax = anchorX !== null ? anchorX - r.left : r.width / 2;
    const ay = anchorY !== null ? anchorY - r.top : r.height / 2;
    const wx = (ax - view.x) / view.zoom;
    const wy = (ay - view.y) / view.zoom;
    view.zoom = Math.max(0.25, Math.min(3, view.zoom * factor));
    view.x = ax - wx * view.zoom;
    view.y = ay - wy * view.zoom;
    render();
  }

  async function createBoard() {
    let idx = boards.length + 1;
    const used = new Set(boards.map((b) => b.name.toLowerCase()));
    while (used.has(`холст ${idx}`)) idx++;
    const nb = { id: `cv_${Date.now().toString(36)}`, name: `Холст ${idx}`, elements: [], updatedAt: Date.now() };
    boards.push(nb);
    activeBoardId = nb.id;
    selectedId = null;
    undoStack = [];
    redoStack = [];
    scheduleSave();
    render();
  }

  function deleteCurrentBoard() {
    if (boards.length <= 1) {
      const b = getActiveBoard();
      if (!b || b.elements.length === 0) return;
      pushHistory();
      b.elements = [];
      selectedId = null;
      render();
      scheduleSave();
      window.ObsApp?.showToast?.('Холст очищен');
      return;
    }
    boards = boards.filter((b) => b.id !== activeBoardId);
    activeBoardId = boards[0].id;
    selectedId = null;
    undoStack = [];
    redoStack = [];
    scheduleSave();
    render();
  }

  function bindEvents() {
    if (initialized) return;
    initialized = true;
    stageEl = document.getElementById('canvas-stage');
    svgEl = document.getElementById('canvas-svg');
    worldEl = document.getElementById('canvas-world');
    if (!stageEl || !svgEl || !worldEl) return;

    // Color swatches
    const swatches = document.getElementById('cv-color-swatches');
    if (swatches) {
      swatches.innerHTML = COLORS.map(
        (c) => `<button type="button" class="cv-swatch ${c === strokeColor ? 'active' : ''}" data-cv-color="${c}" style="background:${c};" title="${c}" aria-label="Цвет ${c}"></button>`
      ).join('');
      swatches.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-cv-color]');
        if (!btn) return;
        strokeColor = btn.dataset.cvColor;
        swatches.querySelectorAll('.cv-swatch').forEach((x) => x.classList.toggle('active', x === btn));
        const b = getActiveBoard();
        const sel = b?.elements.find((el) => el.id === selectedId);
        if (sel) {
          pushHistory();
          sel.color = strokeColor;
          render();
          scheduleSave();
        }
      });
    }

    document.querySelectorAll('[data-cv-tool]').forEach((btn) => {
      btn.addEventListener('click', () => setTool(btn.dataset.cvTool));
    });
    document.getElementById('cv-stroke-width')?.addEventListener('change', (e) => {
      strokeWidth = Number(e.target.value || 2);
      const sel = getActiveBoard()?.elements.find((el) => el.id === selectedId);
      if (sel) { pushHistory(); sel.strokeWidth = strokeWidth; render(); scheduleSave(); }
    });
    document.getElementById('cv-fill-toggle')?.addEventListener('click', (e) => {
      fillEnabled = !fillEnabled;
      e.currentTarget.classList.toggle('active', fillEnabled);
      const sel = getActiveBoard()?.elements.find((el) => el.id === selectedId);
      if (sel) { pushHistory(); sel.fill = fillEnabled; render(); scheduleSave(); }
    });
    document.getElementById('cv-sketch-toggle')?.addEventListener('click', (e) => {
      sketchMode = !sketchMode;
      e.currentTarget.classList.toggle('active', sketchMode);
      const sel = getActiveBoard()?.elements.find((el) => el.id === selectedId);
      if (sel) { pushHistory(); sel.sketch = sketchMode; render(); scheduleSave(); }
    });

    document.getElementById('btn-cv-undo')?.addEventListener('click', undo);
    document.getElementById('btn-cv-redo')?.addEventListener('click', redo);
    document.getElementById('btn-cv-duplicate')?.addEventListener('click', duplicateSelected);
    document.getElementById('btn-cv-delete')?.addEventListener('click', deleteSelected);
    document.getElementById('btn-cv-zoom-in')?.addEventListener('click', () => applyZoom(1.2));
    document.getElementById('btn-cv-zoom-out')?.addEventListener('click', () => applyZoom(1 / 1.2));
    document.getElementById('btn-cv-center')?.addEventListener('click', centerView);
    document.getElementById('btn-cv-export-png')?.addEventListener('click', exportPng);
    document.getElementById('btn-cv-export-svg')?.addEventListener('click', exportSvg);
    document.getElementById('btn-cv-new-board')?.addEventListener('click', createBoard);
    document.getElementById('btn-cv-del-board')?.addEventListener('click', deleteCurrentBoard);
    document.getElementById('btn-cv-clear')?.addEventListener('click', () => {
      const b = getActiveBoard();
      if (!b || b.elements.length === 0) return;
      pushHistory();
      b.elements = [];
      selectedId = null;
      render();
      scheduleSave();
    });
    document.getElementById('canvas-board-select')?.addEventListener('change', (e) => {
      activeBoardId = e.target.value;
      selectedId = null;
      undoStack = [];
      redoStack = [];
      render();
      centerView();
    });
    document.getElementById('canvas-board-name')?.addEventListener('input', (e) => {
      const b = getActiveBoard();
      if (!b) return;
      b.name = e.target.value.trim() || 'Без названия';
      const opt = document.querySelector(`#canvas-board-select option[value="${b.id}"]`);
      if (opt) opt.textContent = b.name;
      scheduleSave();
    });
    document.getElementById('btn-cv-picker-close')?.addEventListener('click', () => {
      closeNotePicker();
      setTool('select');
    });
    document.getElementById('canvas-note-picker-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cv-pick-note]');
      if (btn) addNoteCard(btn.dataset.cvPickNote);
    });

    stageEl.addEventListener('wheel', (e) => {
      if (e.target.closest('.cv-note-picker, .cv-inline-editor, .cv-toolbar, .cv-style-bar, .cv-zoom-bar')) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      applyZoom(factor, e.clientX, e.clientY);
    }, { passive: false });

    stageEl.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.cv-inline-editor, .cv-toolbar, .cv-style-bar, .cv-zoom-bar, .cv-note-picker')) return;
      if (e.button !== 0 && e.button !== 1) return;
      closeNotePicker();
      const b = getActiveBoard();
      if (!b) return;

      if (e.button === 1 || spaceDown || tool === 'hand') {
        interaction = { mode: 'pan', startX: e.clientX, startY: e.clientY, origX: view.x, origY: view.y };
        stageEl.setPointerCapture?.(e.pointerId);
        return;
      }

      const handleEl = e.target.closest('.cv-handle[data-handle]');
      if (handleEl && tool === 'select') {
        const el = b.elements.find((x) => x.id === handleEl.dataset.elId);
        if (el) {
          pushHistory();
          const bn = getElBounds(el);
          interaction = { mode: 'resize', el, handle: handleEl.dataset.handle, startW: ClientToW(e), orig: { ...bn } };
          stageEl.setPointerCapture?.(e.pointerId);
        }
        return;
      }

      const wp = clientToWorld(e.clientX, e.clientY);
      if (tool === 'select') {
        const hitG = e.target.closest('.cv-el[data-el-id]');
        if (hitG) {
          const el = b.elements.find((x) => x.id === hitG.dataset.elId);
          selectedId = el ? el.id : null;
          if (el) {
            pushHistory();
            interaction = { mode: 'move', el, start: wp, snapshot: JSON.parse(JSON.stringify(el)) };
            stageEl.setPointerCapture?.(e.pointerId);
          }
          render();
        } else {
          selectedId = null;
          interaction = { mode: 'pan', startX: e.clientX, startY: e.clientY, origX: view.x, origY: view.y };
          stageEl.setPointerCapture?.(e.pointerId);
          render();
        }
        return;
      }

      if (tool === 'text') {
        e.preventDefault();
        pushHistory();
        const el = { id: uid(), type: 'text', x: wp.x, y: wp.y, color: strokeColor, fontSize: 16, text: '' };
        b.elements.push(el);
        selectedId = null;
        render();
        setTool('select');
        setTimeout(() => openInlineTextEditor(el, true), 0);
        return;
      }

      pushHistory();
      let el = null;
      if (tool === 'pen') {
        el = { id: uid(), type: 'pen', color: strokeColor, strokeWidth, points: [[wp.x, wp.y]] };
      } else if (tool === 'line' || tool === 'arrow') {
        el = { id: uid(), type: tool, x: wp.x, y: wp.y, x2: wp.x, y2: wp.y, color: strokeColor, strokeWidth, sketch: sketchMode };
      } else if (tool === 'rect' || tool === 'ellipse' || tool === 'diamond') {
        el = { id: uid(), type: tool, x: wp.x, y: wp.y, w: 4, h: 4, color: strokeColor, strokeWidth, fill: fillEnabled, sketch: sketchMode, text: '' };
      }
      if (el) {
        b.elements.push(el);
        selectedId = null;
        interaction = { mode: 'draw', el, start: wp };
        stageEl.setPointerCapture?.(e.pointerId);
        render();
      }
    });

    function ClientToW(ev) { return clientToWorld(ev.clientX, ev.clientY); }

    stageEl.addEventListener('pointermove', (e) => {
      if (!interaction) return;
      if (interaction.mode === 'pan') {
        view.x = interaction.origX + (e.clientX - interaction.startX);
        view.y = interaction.origY + (e.clientY - interaction.startY);
        render();
        return;
      }
      const wp = clientToWorld(e.clientX, e.clientY);
      const { el } = interaction;
      if (interaction.mode === 'move') {
        const dx = wp.x - interaction.start.x;
        const dy = wp.y - interaction.start.y;
        const snap = interaction.snapshot;
        if (el.type === 'pen') el.points = snap.points.map(([px, py]) => [px + dx, py + dy]);
        else if (el.type === 'line' || el.type === 'arrow') {
          el.x = snap.x + dx; el.y = snap.y + dy; el.x2 = snap.x2 + dx; el.y2 = snap.y2 + dy;
        } else {
          el.x = snap.x + dx; el.y = snap.y + dy;
        }
        render();
        return;
      }
      if (interaction.mode === 'resize') {
        const o = interaction.orig;
        const dx = wp.x - interaction.startW.x;
        const dy = wp.y - interaction.startW.y;
        let nx = o.x, ny = o.y, nw = o.w, nh = o.h;
        if (interaction.handle.includes('e')) nw = Math.max(36, o.w + dx);
        if (interaction.handle.includes('s')) nh = Math.max(30, o.h + dy);
        if (interaction.handle.includes('w')) { nx = o.x + Math.min(dx, o.w - 36); nw = Math.max(36, o.w - dx); }
        if (interaction.handle.includes('n')) { ny = o.y + Math.min(dy, o.h - 30); nh = Math.max(30, o.h - dy); }
        el.x = nx; el.y = ny; el.w = nw; el.h = nh;
        render();
        return;
      }
      if (interaction.mode === 'draw') {
        if (el.type === 'pen') el.points.push([wp.x, wp.y]);
        else if (el.type === 'line' || el.type === 'arrow') { el.x2 = wp.x; el.y2 = wp.y; }
        else { el.w = wp.x - interaction.start.x; el.h = wp.y - interaction.start.y; }
        render();
      }
    });

    const endInteraction = () => {
      if (!interaction) return;
      const it = interaction;
      interaction = null;
      if (it.mode === 'draw') {
        if (['rect', 'ellipse', 'diamond'].includes(it.el.type)) {
          const bn = getElBounds(it.el);
          if (bn.w < 10 && bn.h < 10) {
            it.el.w = 120; it.el.h = 68;
          } else {
            it.el.x = bn.x; it.el.y = bn.y; it.el.w = bn.w; it.el.h = bn.h;
          }
        }
        if (it.el.type !== 'pen') setTool('select');
      }
      scheduleSave();
      render();
    };
    stageEl.addEventListener('pointerup', endInteraction);
    stageEl.addEventListener('pointercancel', endInteraction);

    stageEl.addEventListener('dblclick', (e) => {
      if (e.target.closest('.cv-inline-editor, .cv-toolbar, .cv-style-bar, .cv-zoom-bar, .cv-note-picker')) return;
      const hitG = e.target.closest('.cv-el[data-el-id]');
      if (!hitG) return;
      const el = getActiveBoard()?.elements.find((x) => x.id === hitG.dataset.elId);
      if (!el) return;
      if (el.type === 'note' && el.notePath) {
        window.ObsApp?.openNote?.(el.notePath);
        window.ObsApp?.switchView?.('notes');
        return;
      }
      if (['text', 'rect', 'ellipse', 'diamond'].includes(el.type)) {
        openInlineTextEditor(el, false);
      }
    });

    document.addEventListener('keydown', (e) => {
      const cvView = document.getElementById('view-canvas');
      if (!cvView?.classList.contains('active')) return;
      const active = document.activeElement;
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT')) return;
      if (e.code === 'Space') { spaceDown = true; stageEl.style.cursor = 'grab'; return; }
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
      if ((e.ctrlKey || e.metaKey) && ((k === 'z' && e.shiftKey) || k === 'y')) { e.preventDefault(); redo(); return; }
      if ((e.ctrlKey || e.metaKey) && k === 'd' && selectedId) { e.preventDefault(); duplicateSelected(); return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) { e.preventDefault(); deleteSelected(); return; }
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const map = { v: 'select', h: 'hand', r: 'rect', o: 'ellipse', d: 'diamond', a: 'arrow', l: 'line', p: 'pen', t: 'text', n: 'note' };
        if (map[k]) setTool(map[k]);
      }
    });
    document.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        spaceDown = false;
        if (stageEl) stageEl.style.cursor = '';
      }
    });
  }

  async function refresh() {
    if (!initialized) bindEvents();
    await loadBoards();
    render();
    if (view.x === 0 && view.y === 0) centerView();
  }

  async function getAllBoards() {
    if (boards.length === 0) await loadBoards();
    return boards;
  }

  async function importBoards(list) {
    if (!Array.isArray(list) || list.length === 0) return;
    boards = list;
    activeBoardId = boards[0].id;
    await window.ObsDB.setMeta(STORE_KEY, boards);
    if (initialized) render();
  }

  return { bindEvents, refresh, getAllBoards, importBoards, smoothPenPath, sketchLinePath };
})();
