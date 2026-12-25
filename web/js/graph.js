window.ObsGraph = (() => {
  let nodes = [];
  let edges = [];
  let simNodes = [];
  let animId = null;
  let camX = 0;
  let camY = 0;
  let zoom = 1;
  let hoverNode = null;
  let dragNode = null;
  let isPanning = false;
  let lastMouse = { x: 0, y: 0 };
  let filterText = '';

  function buildFromNotes(notesList, includeTags) {
    const map = new Map();
    const newEdges = [];
    const lookup = new Map();

    for (const n of notesList) {
      const m = n.meta || n;
      const id = `note:${m.path}`;
      map.set(id, { id, label: m.title, kind: 'note', path: m.path, degree: 0 });
      lookup.set(m.path.replace(/\.md$/i, '').toLowerCase(), id);
      if (!lookup.has(m.title.toLowerCase())) {
        lookup.set(m.title.toLowerCase(), id);
      }
    }

    const edgeSet = new Set();
    for (const n of notesList) {
      const m = n.meta || n;
      const src = `note:${m.path}`;
      for (const l of m.links || []) {
        const key = l.replace(/\\/g, '/').replace(/\.md$/i, '').toLowerCase();
        let tgt = lookup.get(key);
        if (!tgt) {
          tgt = `ghost:${key}`;
          if (!map.has(tgt)) {
            map.set(tgt, { id: tgt, label: l, kind: 'ghost', path: null, degree: 0 });
          }
        }
        if (src !== tgt) {
          const ek = `${src}->${tgt}`;
          if (!edgeSet.has(ek)) {
            edgeSet.add(ek);
            newEdges.push({ source: src, target: tgt, kind: 'wikilink' });
          }
        }
      }
      if (includeTags) {
        for (const t of m.tags || []) {
          const tid = `tag:${t.toLowerCase()}`;
          if (!map.has(tid)) {
            map.set(tid, { id: tid, label: `#${t}`, kind: 'tag', path: null, degree: 0 });
          }
          const ek = `${src}->${tid}`;
          if (!edgeSet.has(ek)) {
            edgeSet.add(ek);
            newEdges.push({ source: src, target: tid, kind: 'tag' });
          }
        }
      }
    }

    for (const e of newEdges) {
      const s = map.get(e.source);
      const t = map.get(e.target);
      if (s) s.degree++;
      if (t) t.degree++;
    }

    return { nodes: Array.from(map.values()), edges: newEdges };
  }

  async function loadAndRender() {
    const showTags = document.getElementById('graph-show-tags')?.checked ?? true;
    let data = null;
    try {
      data = await window.ObsSync.apiFetch(`/api/graph?tags=${showTags}`);
    } catch {
      const cached = await window.ObsDB.getAllNotes();
      data = buildFromNotes(cached, showTags);
    }
    nodes = data.nodes || [];
    edges = data.edges || [];

    const prevMap = new Map(simNodes.map((n) => [n.id, n]));
    simNodes = nodes.map((n, i) => {
      const prev = prevMap.get(n.id);
      const angle = (i / Math.max(1, nodes.length)) * Math.PI * 2;
      const rad = 120 + (i % 5) * 35;
      return {
        ...n,
        x: prev ? prev.x : Math.cos(angle) * rad,
        y: prev ? prev.y : Math.sin(angle) * rad,
        vx: 0,
        vy: 0
      };
    });

    startLoop();
  }

  function startLoop() {
    if (animId) cancelAnimationFrame(animId);
    const canvas = document.getElementById('graph-canvas');
    if (!canvas) return;

    const tick = () => {
      if (!document.getElementById('view-graph')?.classList.contains('active')) {
        animId = null;
        return;
      }
      stepPhysics();
      draw(canvas);
      animId = requestAnimationFrame(tick);
    };
    animId = requestAnimationFrame(tick);
  }

  function stepPhysics() {
    const nodeById = new Map(simNodes.map((n) => [n.id, n]));
    const nLen = simNodes.length;
    for (let i = 0; i < nLen; i++) {
      const a = simNodes[i];
      if (a === dragNode) continue;
      // Gentle gravity to origin
      a.vx += -a.x * 0.002;
      a.vy += -a.y * 0.002;

      for (let j = i + 1; j < nLen; j++) {
        const b = simNodes[j];
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let dist2 = dx * dx + dy * dy + 0.01;
        if (dist2 > 160000) continue;
        const repulse = 1400 / dist2;
        const dist = Math.sqrt(dist2);
        const fx = (dx / dist) * repulse;
        const fy = (dy / dist) * repulse;
        if (a !== dragNode) {
          a.vx += fx;
          a.vy += fy;
        }
        if (b !== dragNode) {
          b.vx -= fx;
          b.vy -= fy;
        }
      }
    }

    for (const e of edges) {
      const s = nodeById.get(e.source);
      const t = nodeById.get(e.target);
      if (!s || !t) continue;
      const dx = t.x - s.x;
      const dy = t.y - s.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const targetLen = e.kind === 'tag' ? 95 : 120;
      const force = (dist - targetLen) * 0.018;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      if (s !== dragNode) {
        s.vx += fx;
        s.vy += fy;
      }
      if (t !== dragNode) {
        t.vx -= fx;
        t.vy -= fy;
      }
    }

    for (const n of simNodes) {
      if (n === dragNode) continue;
      n.vx *= 0.84;
      n.vy *= 0.84;
      n.x += n.vx;
      n.y += n.vy;
    }
  }

  function draw(canvas) {
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.floor(rect.width * dpr) || canvas.height !== Math.floor(rect.height * dpr)) {
      canvas.width = Math.floor(rect.width * dpr);
      canvas.height = Math.floor(rect.height * dpr);
    }

    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, rect.width, rect.height);

    ctx.translate(rect.width / 2 + camX, rect.height / 2 + camY);
    ctx.scale(zoom, zoom);

    const nodeById = new Map(simNodes.map((n) => [n.id, n]));
    const neighbors = new Set();
    if (hoverNode) {
      neighbors.add(hoverNode.id);
      for (const e of edges) {
        if (e.source === hoverNode.id) neighbors.add(e.target);
        if (e.target === hoverNode.id) neighbors.add(e.source);
      }
    }

    const q = filterText.trim().toLowerCase();

    // Draw edges
    for (const e of edges) {
      const s = nodeById.get(e.source);
      const t = nodeById.get(e.target);
      if (!s || !t) continue;
      const active = !hoverNode || (neighbors.has(s.id) && neighbors.has(t.id));
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(t.x, t.y);
      ctx.strokeStyle = active
        ? e.kind === 'tag'
          ? 'rgba(34, 197, 94, 0.35)'
          : 'rgba(139, 92, 246, 0.55)'
        : 'rgba(140, 140, 160, 0.08)';
      ctx.lineWidth = active && hoverNode ? 1.8 / zoom : 1 / zoom;
      ctx.stroke();
    }

    // Draw nodes
    const textColor = getComputedStyle(document.documentElement).getPropertyValue('--text').trim() || '#e6e8f0';
    for (const n of simNodes) {
      const matchesFilter = !q || n.label.toLowerCase().includes(q);
      const isActive = (!hoverNode || neighbors.has(n.id)) && matchesFilter;
      const r = Math.min(16, 6 + Math.sqrt(n.degree || 0) * 2.4);

      ctx.beginPath();
      ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
      if (n.kind === 'tag') ctx.fillStyle = isActive ? '#22c55e' : 'rgba(34,197,94,0.2)';
      else if (n.kind === 'ghost') ctx.fillStyle = isActive ? '#f59e0b' : 'rgba(245,158,11,0.2)';
      else ctx.fillStyle = isActive ? '#8b5cf6' : 'rgba(139,92,246,0.2)';
      ctx.fill();

      if (n === hoverNode) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2 / zoom;
        ctx.stroke();
      }

      if (zoom > 0.55 || n === hoverNode || (q && matchesFilter)) {
        ctx.font = `${Math.max(10, 12 / Math.sqrt(zoom))}px Inter, sans-serif`;
        ctx.fillStyle = isActive ? textColor : 'rgba(150,155,175,0.25)';
        ctx.textAlign = 'center';
        ctx.fillText(n.label, n.x, n.y + r + 13 / Math.sqrt(zoom));
      }
    }

    ctx.restore();
  }

  function screenToWorld(canvas, clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      x: (sx - rect.width / 2 - camX) / zoom,
      y: (sy - rect.height / 2 - camY) / zoom
    };
  }

  function pickNode(wx, wy) {
    for (let i = simNodes.length - 1; i >= 0; i--) {
      const n = simNodes[i];
      const r = Math.min(18, 8 + Math.sqrt(n.degree || 0) * 2.4);
      const dx = n.x - wx;
      const dy = n.y - wy;
      if (dx * dx + dy * dy <= r * r * 1.4) return n;
    }
    return null;
  }

  function bindEvents() {
    const canvas = document.getElementById('graph-canvas');
    if (!canvas) return;
    let moved = false;

    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId);
      const w = screenToWorld(canvas, e.clientX, e.clientY);
      const hit = pickNode(w.x, w.y);
      moved = false;
      lastMouse = { x: e.clientX, y: e.clientY };
      if (hit) dragNode = hit;
      else isPanning = true;
    });

    canvas.addEventListener('pointermove', (e) => {
      const w = screenToWorld(canvas, e.clientX, e.clientY);
      if (dragNode) {
        if (Math.hypot(e.clientX - lastMouse.x, e.clientY - lastMouse.y) > 4) moved = true;
        dragNode.x = w.x;
        dragNode.y = w.y;
        dragNode.vx = 0;
        dragNode.vy = 0;
        return;
      }
      if (isPanning) {
        const dx = e.clientX - lastMouse.x;
        const dy = e.clientY - lastMouse.y;
        if (Math.hypot(dx, dy) > 3) moved = true;
        camX += dx;
        camY += dy;
        lastMouse = { x: e.clientX, y: e.clientY };
        return;
      }
      hoverNode = pickNode(w.x, w.y);
      canvas.style.cursor = hoverNode ? 'pointer' : 'grab';
    });

    canvas.addEventListener('pointerup', () => {
      if (dragNode && !moved) {
        if (dragNode.kind === 'note' && dragNode.path) {
          window.ObsApp?.openNote(dragNode.path);
          window.ObsApp?.switchView('notes');
        } else if (dragNode.kind === 'ghost') {
          window.ObsApp?.createOrOpenWikilink(dragNode.label);
          window.ObsApp?.switchView('notes');
        } else if (dragNode.kind === 'tag') {
          window.ObsApp?.searchByTag(dragNode.label.slice(1));
        }
      }
      dragNode = null;
      isPanning = false;
    });

    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.1 : 0.9;
        zoom = Math.max(0.25, Math.min(3.5, zoom * factor));
      },
      { passive: false }
    );

    document.getElementById('graph-show-tags')?.addEventListener('change', loadAndRender);
    document.getElementById('graph-filter-input')?.addEventListener('input', (e) => {
      filterText = e.target.value;
    });
    document.getElementById('btn-graph-recenter')?.addEventListener('click', () => {
      camX = 0;
      camY = 0;
      zoom = 1;
    });
  }

  // --- Mini Local 1-Hop Graph inside Note Inspector ---
  let localLayoutNodes = [];
  let localHover = null;

  function renderLocalGraph(canvasId, doc) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || !doc) return;

    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 248;
    const h = canvas.clientHeight || 164;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const cx = w / 2;
    const cy = h / 2;
    const neighbors = [];
    const seen = new Set();

    const addNeighbor = (item) => {
      if (seen.has(item.id)) return;
      seen.add(item.id);
      neighbors.push(item);
    };

    for (const bl of doc.backlinks || []) {
      if (bl.source_path !== doc.meta.path) {
        addNeighbor({
          id: `in:${bl.source_path}`,
          label: bl.source_title,
          kind: 'backlink',
          path: bl.source_path
        });
      }
    }
    for (const ol of doc.outgoing_links || []) {
      if (ol.resolved_path !== doc.meta.path) {
        addNeighbor({
          id: `out:${ol.target.toLowerCase()}`,
          label: ol.target,
          kind: ol.exists ? 'outlink' : 'ghost',
          path: ol.resolved_path || null
        });
      }
    }
    for (const tag of (doc.meta.tags || []).slice(0, 6)) {
      addNeighbor({
        id: `tag:${tag.toLowerCase()}`,
        label: `#${tag}`,
        kind: 'tag',
        tag
      });
    }

    const total = neighbors.length;
    localLayoutNodes = [
      { id: 'center', label: doc.meta.title, kind: 'center', path: doc.meta.path, x: cx, y: cy, r: 9 }
    ];

    neighbors.forEach((nb, idx) => {
      const angle = (idx / Math.max(1, total)) * Math.PI * 2 - Math.PI / 2;
      const rad = total > 7 && idx % 2 === 1 ? Math.min(w, h) * 0.28 : Math.min(w, h) * 0.38;
      localLayoutNodes.push({
        ...nb,
        x: cx + Math.cos(angle) * rad,
        y: cy + Math.sin(angle) * rad,
        r: 6
      });
    });

    // Draw edges
    for (let i = 1; i < localLayoutNodes.length; i++) {
      const nb = localLayoutNodes[i];
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(nb.x, nb.y);
      ctx.strokeStyle =
        nb.kind === 'tag'
          ? 'rgba(34,197,94,0.45)'
          : nb.kind === 'ghost'
          ? 'rgba(245,158,11,0.45)'
          : nb.kind === 'backlink'
          ? 'rgba(6,182,212,0.55)'
          : 'rgba(139,92,246,0.55)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }

    const textColor =
      getComputedStyle(document.documentElement).getPropertyValue('--text').trim() || '#e6e8f0';
    for (const node of localLayoutNodes) {
      ctx.beginPath();
      ctx.arc(node.x, node.y, node.r, 0, Math.PI * 2);
      if (node.kind === 'center') ctx.fillStyle = '#8b5cf6';
      else if (node.kind === 'backlink') ctx.fillStyle = '#06b6d4';
      else if (node.kind === 'outlink') ctx.fillStyle = '#6366f1';
      else if (node.kind === 'ghost') ctx.fillStyle = '#f59e0b';
      else ctx.fillStyle = '#22c55e';
      ctx.fill();

      if (localHover && localHover.id === node.id) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      const shortLbl = node.label.length > 15 ? node.label.slice(0, 14) + '…' : node.label;
      ctx.font = node.kind === 'center' ? '700 11px Inter, sans-serif' : '10px Inter, sans-serif';
      ctx.fillStyle = textColor;
      ctx.textAlign = 'center';
      ctx.fillText(shortLbl, node.x, node.y + node.r + 11);
    }

    if (total === 0) {
      ctx.font = '11px Inter, sans-serif';
      ctx.fillStyle = 'rgba(150,155,175,0.75)';
      ctx.textAlign = 'center';
      ctx.fillText('Добавьте [[ссылку]] или #тег', cx, h - 10);
    }

    if (!canvas.dataset.localBound) {
      canvas.dataset.localBound = '1';
      canvas.addEventListener('mousemove', (e) => {
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const hit = localLayoutNodes.find((n) => (n.x - mx) ** 2 + (n.y - my) ** 2 <= (n.r + 5) ** 2);
        canvas.style.cursor = hit && hit.kind !== 'center' ? 'pointer' : 'default';
      });
      canvas.addEventListener('click', (e) => {
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const hit = localLayoutNodes.find((n) => (n.x - mx) ** 2 + (n.y - my) ** 2 <= (n.r + 6) ** 2);
        if (!hit || hit.kind === 'center') return;
        if ((hit.kind === 'backlink' || hit.kind === 'outlink') && hit.path) {
          window.ObsApp?.openNote(hit.path);
        } else if (hit.kind === 'ghost') {
          window.ObsApp?.createOrOpenWikilink(hit.label);
        } else if (hit.kind === 'tag' && hit.tag) {
          window.ObsApp?.searchByTag(hit.tag);
        }
      });
    }
  }

  return { loadAndRender, bindEvents, renderLocalGraph };
})();
