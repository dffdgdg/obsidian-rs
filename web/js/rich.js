/* Offline zero-CDN renderer for Math (LaTeX-lite) and Mermaid-lite SVG Diagrams */
window.ObsRich = (() => {
  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // --- LaTeX-lite -> Semantic HTML/Unicode Math ---
  const MATH_SYMS = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
    zeta: 'ζ', eta: 'η', theta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ',
    mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ',
    upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
    Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
    Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
    cdot: '·', times: '×', div: '÷', pm: '±', mp: '∓', neq: '≠', ne: '≠',
    leq: '≤', le: '≤', geq: '≥', ge: '≥', approx: '≈', equiv: '≡', sim: '∼',
    infty: '∞', to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒',
    Leftarrow: '⇐', leftrightarrow: '↔', Leftrightarrow: '⇔', mapsto: '↦',
    in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', supset: '⊃', cup: '∪', cap: '∩',
    emptyset: '∅', forall: '∀', exists: '∃', neg: '¬', land: '∧', lor: '∨',
    sum: '∑', prod: '∏', int: '∫', iint: '∬', oint: '∮', partial: '∂', nabla: '∇',
    dots: '…', cdots: '⋯', ldots: '…', degree: '°', angle: '∠', perp: '⊥', parallel: '∥',
    quad: '&emsp;', qquad: '&emsp;&emsp;', ',': '&thinsp;', ';': '&ensp;'
  };

  function readGroup(src, pos) {
    while (pos < src.length && src[pos] === ' ') pos++;
    if (pos >= src.length) return { content: '', next: pos };
    if (src[pos] === '{') {
      let depth = 1;
      let i = pos + 1;
      while (i < src.length && depth > 0) {
        if (src[i] === '\\' && i + 1 < src.length) {
          i += 2;
          continue;
        }
        if (src[i] === '{') depth++;
        else if (src[i] === '}') depth--;
        i++;
      }
      return { content: src.slice(pos + 1, i - 1), next: i };
    }
    if (src[pos] === '\\') {
      const m = src.slice(pos + 1).match(/^[A-Za-z]+|./);
      const tok = m ? '\\' + m[0] : '\\';
      return { content: tok, next: pos + tok.length };
    }
    return { content: src[pos], next: pos + 1 };
  }

  function parseMathExpr(src) {
    let out = '';
    let i = 0;
    while (i < src.length) {
      const ch = src[i];
      if (ch === '\\') {
        // Matrix / cases environment
        const envM = src.slice(i).match(/^\\begin\{(pmatrix|bmatrix|vmatrix|cases)\}([\s\S]*?)\\end\{\1\}/);
        if (envM) {
          const kind = envM[1];
          const rows = envM[2].trim().split(/\\\\/).map((r) => r.trim()).filter(Boolean);
          const tableRows = rows
            .map((r) => `<tr>${r.split('&').map((c) => `<td>${parseMathExpr(c.trim())}</td>`).join('')}</tr>`)
            .join('');
          out += `<span class="math-env math-${kind}"><table class="math-matrix">${tableRows}</table></span>`;
          i += envM[0].length;
          continue;
        }
        const m = src.slice(i + 1).match(/^[A-Za-z]+|./);
        const cmd = m ? m[0] : '';
        i += 1 + cmd.length;
        if (cmd === 'left' || cmd === 'right') continue;
        if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac') {
          const num = readGroup(src, i);
          const den = readGroup(src, num.next);
          i = den.next;
          out += `<span class="math-frac"><span class="math-num">${parseMathExpr(num.content)}</span><span class="math-den">${parseMathExpr(den.content)}</span></span>`;
          continue;
        }
        if (cmd === 'sqrt') {
          let idxHtml = '';
          if (src[i] === '[') {
            const close = src.indexOf(']', i);
            if (close > i) {
              idxHtml = `<sup class="math-root-idx">${parseMathExpr(src.slice(i + 1, close))}</sup>`;
              i = close + 1;
            }
          }
          const arg = readGroup(src, i);
          i = arg.next;
          out += `<span class="math-sqrt">${idxHtml}<span class="math-radic">√</span><span class="math-rad-body">${parseMathExpr(arg.content)}</span></span>`;
          continue;
        }
        if (cmd === 'text' || cmd === 'mathrm' || cmd === 'operatorname') {
          const arg = readGroup(src, i);
          i = arg.next;
          out += `<span class="math-text">${esc(arg.content)}</span>`;
          continue;
        }
        if (cmd === 'mathbf' || cmd === 'boldsymbol') {
          const arg = readGroup(src, i);
          i = arg.next;
          out += `<strong>${parseMathExpr(arg.content)}</strong>`;
          continue;
        }
        if (cmd === 'bar' || cmd === 'overline') {
          const arg = readGroup(src, i);
          i = arg.next;
          out += `<span class="math-overline">${parseMathExpr(arg.content)}</span>`;
          continue;
        }
        if (cmd === 'hat') {
          const arg = readGroup(src, i);
          i = arg.next;
          out += `${parseMathExpr(arg.content)}\u0302`;
          continue;
        }
        if (cmd === 'vec') {
          const arg = readGroup(src, i);
          i = arg.next;
          out += `${parseMathExpr(arg.content)}\u20d7`;
          continue;
        }
        if (cmd === '\\') {
          out += '<br/>';
          continue;
        }
        if (MATH_SYMS[cmd]) {
          out += `<span class="math-sym">${MATH_SYMS[cmd]}</span>`;
          continue;
        }
        if (/^(sin|cos|tan|cot|log|ln|lg|exp|lim|min|max|sup|inf|det|mod)$/.test(cmd)) {
          out += `<span class="math-fn">${esc(cmd)}</span>`;
          continue;
        }
        out += esc(cmd);
        continue;
      }
      if (ch === '^' || ch === '_') {
        const arg = readGroup(src, i + 1);
        i = arg.next;
        const tag = ch === '^' ? 'sup' : 'sub';
        out += `<${tag}>${parseMathExpr(arg.content)}</${tag}>`;
        continue;
      }
      if (ch === '{') {
        const grp = readGroup(src, i);
        i = grp.next;
        out += parseMathExpr(grp.content);
        continue;
      }
      if (ch === '-') out += '−';
      else if (ch === ' ') out += ' ';
      else if (/[A-Za-z]/.test(ch)) out += `<span class="math-var">${ch}</span>`;
      else out += esc(ch);
      i++;
    }
    return out;
  }

  function renderMath(tex, displayMode = false) {
    const body = parseMathExpr(String(tex || '').trim());
    return displayMode
      ? `<div class="math-block">${body}</div>`
      : `<span class="math-inline">${body}</span>`;
  }

  // --- Mermaid-lite SVG Renderer (flowchart/graph, pie, sequenceDiagram) ---
  function parseNodeToken(raw) {
    const s = raw.trim();
    const patterns = [
      { re: /^([A-Za-z0-9_-]+)\(\((.+?)\)\)$/, shape: 'circle' },
      { re: /^([A-Za-z0-9_-]+)\(\[(.+?)\]\)$/, shape: 'stadium' },
      { re: /^([A-Za-z0-9_-]+)\{(.+?)\}$/, shape: 'diamond' },
      { re: /^([A-Za-z0-9_-]+)\((.+?)\)$/, shape: 'round' },
      { re: /^([A-Za-z0-9_-]+)\[(.+?)\]$/, shape: 'rect' },
      { re: /^([A-Za-z0-9_-]+)$/, shape: 'rect' }
    ];
    for (const p of patterns) {
      const m = s.match(p.re);
      if (m) {
        return { id: m[1], label: (m[2] ?? m[1]).replace(/^["']|["']$/g, '').trim(), shape: p.shape };
      }
    }
    return null;
  }

  function renderFlowchart(lines, dirRaw) {
    const dir = (dirRaw || 'TD').toUpperCase();
    const horiz = dir === 'LR' || dir === 'RL';
    const nodes = new Map();
    const edges = [];

    const ensureNode = (tok) => {
      const parsed = parseNodeToken(tok);
      if (!parsed) return null;
      const existing = nodes.get(parsed.id);
      if (!existing) {
        nodes.set(parsed.id, { ...parsed, hasExplicitLabel: tok.includes('[') || tok.includes('(') || tok.includes('{') });
      } else if (!existing.hasExplicitLabel && (tok.includes('[') || tok.includes('(') || tok.includes('{'))) {
        existing.label = parsed.label;
        existing.shape = parsed.shape;
        existing.hasExplicitLabel = true;
      }
      return parsed.id;
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('%%') || line.startsWith('subgraph') || line === 'end' || line.startsWith('classDef') || line.startsWith('style')) continue;
      // Split edge syntax: A -->|lbl| B or A -.-> B or A ==> B or A --> B
      const edgeM = line.match(/^(.+?)\s*(-->|-\.->|==>|---|-\.-)\s*(?:\|([^|]+)\|)?\s*(.+)$/);
      if (edgeM) {
        const fromId = ensureNode(edgeM[1]);
        const arrow = edgeM[2];
        const eLabel = (edgeM[3] || '').trim();
        const toId = ensureNode(edgeM[4]);
        if (fromId && toId) edges.push({ from: fromId, to: toId, arrow, label: eLabel });
      } else {
        ensureNode(line);
      }
    }

    if (nodes.size === 0) return '<div class="muted">Нет узлов для отображения</div>';

    // BFS layering
    const indeg = new Map();
    const adj = new Map();
    for (const id of nodes.keys()) { indeg.set(id, 0); adj.set(id, []); }
    for (const e of edges) {
      adj.get(e.from)?.push(e.to);
      indeg.set(e.to, (indeg.get(e.to) || 0) + 1);
    }

    const layer = new Map();
    const queue = [];
    for (const [id, d] of indeg.entries()) {
      if (d === 0) { queue.push(id); layer.set(id, 0); }
    }
    if (queue.length === 0) {
      const firstId = nodes.keys().next().value;
      queue.push(firstId);
      layer.set(firstId, 0);
    }

    let safety = 0;
    while (queue.length > 0 && safety++ < 500) {
      const u = queue.shift();
      const lu = layer.get(u) || 0;
      for (const v of adj.get(u) || []) {
        if (!layer.has(v)) {
          layer.set(v, lu + 1);
          queue.push(v);
        } else if (layer.get(v) <= lu && lu < nodes.size) {
          // avoid infinite cycles
          if (safety < nodes.size * 3) layer.set(v, Math.max(layer.get(v), lu + 1));
        }
      }
    }
    for (const id of nodes.keys()) if (!layer.has(id)) layer.set(id, 0);

    const byLayer = new Map();
    for (const [id, l] of layer.entries()) {
      if (!byLayer.has(l)) byLayer.set(l, []);
      byLayer.get(l).push(id);
    }
    const maxLayer = Math.max(...Array.from(byLayer.keys()), 0);
    const layerOrder = Array.from({ length: maxLayer + 1 }, (_, i) => byLayer.get(i) || []);
    if (dir === 'RL' || dir === 'BT') layerOrder.reverse();

    const pos = new Map();
    let maxBreadth = 1;
    for (const arr of layerOrder) maxBreadth = Math.max(maxBreadth, arr.length);

    const nodeW = (n) => Math.max(92, Math.min(184, n.label.length * 7.8 + 28));
    const nodeH = (n) => (n.shape === 'diamond' ? 54 : 38);
    const gapX = horiz ? 56 : 28;
    const gapY = horiz ? 26 : 52;

    if (horiz) {
      let curX = 24;
      for (const arr of layerOrder) {
        const colW = Math.max(...arr.map((id) => nodeW(nodes.get(id))), 92);
        const totalH = arr.reduce((acc, id) => acc + nodeH(nodes.get(id)), 0) + Math.max(0, arr.length - 1) * gapY;
        const maxH = maxBreadth * 64;
        let curY = Math.max(24, (maxH - totalH) / 2);
        for (const id of arr) {
          const n = nodes.get(id);
          const w = nodeW(n);
          const h = nodeH(n);
          pos.set(id, { cx: curX + colW / 2, cy: curY + h / 2, w, h });
          curY += h + gapY;
        }
        curX += colW + gapX;
      }
    } else {
      let curY = 24;
      for (const arr of layerOrder) {
        const rowH = Math.max(...arr.map((id) => nodeH(nodes.get(id))), 38);
        const totalW = arr.reduce((acc, id) => acc + nodeW(nodes.get(id)), 0) + Math.max(0, arr.length - 1) * gapX;
        const maxW = maxBreadth * 165;
        let curX = Math.max(24, (maxW - totalW) / 2);
        for (const id of arr) {
          const n = nodes.get(id);
          const w = nodeW(n);
          const h = nodeH(n);
          pos.set(id, { cx: curX + w / 2, cy: curY + rowH / 2, w, h });
          curX += w + gapX;
        }
        curY += rowH + gapY;
      }
    }

    let svgW = 240;
    let svgH = 120;
    for (const p of pos.values()) {
      svgW = Math.max(svgW, p.cx + p.w / 2 + 28);
      svgH = Math.max(svgH, p.cy + p.h / 2 + 28);
    }

    const markerId = 'arr_' + Math.random().toString(36).slice(2, 8);
    const defs = `<defs><marker id="${markerId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="currentColor" opacity="0.75"/></marker></defs>`;

    const edgeSvgs = edges.map((e) => {
      const a = pos.get(e.from);
      const b = pos.get(e.to);
      if (!a || !b) return '';
      let x1 = a.cx, y1 = a.cy, x2 = b.cx, y2 = b.cy;
      if (horiz) {
        x1 = a.cx + (b.cx >= a.cx ? a.w / 2 : -a.w / 2);
        x2 = b.cx + (b.cx >= a.cx ? -b.w / 2 : b.w / 2);
      } else {
        y1 = a.cy + (b.cy >= a.cy ? a.h / 2 : -a.h / 2);
        y2 = b.cy + (b.cy >= a.cy ? -b.h / 2 : b.h / 2);
      }
      const dash = e.arrow.includes('.') ? 'stroke-dasharray="5,4"' : '';
      const sw = e.arrow.startsWith('==') ? '2.6' : '1.6';
      const hasHead = e.arrow.includes('>');
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const lbl = e.label
        ? `<rect x="${mx - e.label.length * 3.4 - 5}" y="${my - 9}" width="${e.label.length * 6.8 + 10}" height="17" rx="4" class="mmd-edge-bg"/><text x="${mx}" y="${my + 4}" text-anchor="middle" class="mmd-edge-lbl">${esc(e.label)}</text>`
        : '';
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="mmd-edge" stroke-width="${sw}" ${dash} ${hasHead ? `marker-end="url(#${markerId})"` : ''}/>${lbl}`;
    });

    const nodeSvgs = Array.from(nodes.values()).map((n) => {
      const p = pos.get(n.id);
      const lx = p.cx - p.w / 2;
      const ty = p.cy - p.h / 2;
      let shapeEl = `<rect x="${lx}" y="${ty}" width="${p.w}" height="${p.h}" rx="7" class="mmd-node-shape"/>`;
      if (n.shape === 'round') {
        shapeEl = `<rect x="${lx}" y="${ty}" width="${p.w}" height="${p.h}" rx="19" class="mmd-node-shape"/>`;
      } else if (n.shape === 'stadium') {
        shapeEl = `<rect x="${lx}" y="${ty}" width="${p.w}" height="${p.h}" rx="${p.h / 2}" class="mmd-node-shape"/>`;
      } else if (n.shape === 'circle') {
        const rad = Math.max(24, Math.min(48, p.w / 2));
        shapeEl = `<circle cx="${p.cx}" cy="${p.cy}" r="${rad}" class="mmd-node-shape"/>`;
      } else if (n.shape === 'diamond') {
        shapeEl = `<polygon points="${p.cx},${ty} ${lx + p.w},${p.cy} ${p.cx},${ty + p.h} ${lx},${p.cy}" class="mmd-node-shape mmd-diamond"/>`;
      }
      return `<g class="mmd-node">${shapeEl}<text x="${p.cx}" y="${p.cy + 4}" text-anchor="middle" class="mmd-node-lbl">${esc(n.label)}</text></g>`;
    });

    return `<svg class="mmd-svg" viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" style="max-width:100%;height:auto;">${defs}${edgeSvgs.join('')}${nodeSvgs.join('')}</svg>`;
  }

  function renderPie(lines) {
    let title = '';
    const slices = [];
    for (const raw of lines) {
      const l = raw.trim();
      if (!l || l.startsWith('%%')) continue;
      const tm = l.match(/^title\s+(.+)$/i);
      if (tm) { title = tm[1].trim(); continue; }
      const sm = l.match(/^"([^"]+)"\s*:\s*([0-9.]+)$/);
      if (sm) slices.push({ label: sm[1], value: Math.max(0, Number(sm[2])) });
    }
    const total = slices.reduce((a, s) => a + s.value, 0);
    if (!total) return '<div class="muted">Нет данных для круговой диаграммы</div>';
    const colors = ['#8b5cf6', '#3b82f6', '#22c55e', '#f59e0b', '#ec4899', '#06b6d4', '#ef4444', '#64748b'];
    const cx = 86, cy = 86, r = 68;
    let angle = -Math.PI / 2;
    const paths = slices.map((s, i) => {
      const frac = s.value / total;
      const nextAngle = angle + frac * Math.PI * 2;
      const x1 = cx + r * Math.cos(angle);
      const y1 = cy + r * Math.sin(angle);
      const x2 = cx + r * Math.cos(nextAngle);
      const y2 = cy + r * Math.sin(nextAngle);
      const large = frac > 0.5 ? 1 : 0;
      const d = slices.length === 1
        ? `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r} Z`
        : `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`;
      angle = nextAngle;
      return `<path d="${d}" fill="${colors[i % colors.length]}" stroke="var(--bg)" stroke-width="1.5"/>`;
    });
    const legend = slices.map((s, i) => {
      const pct = Math.round((s.value / total) * 100);
      return `<g transform="translate(178, ${28 + i * 22})"><rect width="12" height="12" rx="3" fill="${colors[i % colors.length]}"/><text x="18" y="10" class="mmd-node-lbl" style="font-size:12px;">${esc(s.label)} — ${pct}%</text></g>`;
    });
    const h = Math.max(176, 36 + slices.length * 22);
    return `${title ? `<div class="mmd-title">${esc(title)}</div>` : ''}<svg class="mmd-svg" viewBox="0 0 380 ${h}" width="380" style="max-width:100%;height:auto;">${paths.join('')}${legend.join('')}</svg>`;
  }

  function renderSequence(lines) {
    const actors = [];
    const actorSet = new Set();
    const msgs = [];
    const ensureActor = (name) => {
      const n = name.trim();
      if (n && !actorSet.has(n)) { actorSet.add(n); actors.push(n); }
    };
    for (const raw of lines) {
      const l = raw.trim();
      if (!l || l.startsWith('%%')) continue;
      const pm = l.match(/^(?:participant|actor)\s+([A-Za-zА-Яа-яЁё0-9_-]+)(?:\s+as\s+(.+))?$/i);
      if (pm) { ensureActor(pm[1]); continue; }
      const mm = l.match(/^([^:\->]+?)\s*(-->>|->>|-->|->)\s*([^:]+?)\s*:\s*(.*)$/);
      if (mm) {
        ensureActor(mm[1]);
        ensureActor(mm[3]);
        msgs.push({ from: mm[1].trim(), to: mm[3].trim(), arrow: mm[2], text: mm[4].trim() });
      }
    }
    if (actors.length === 0) return '<div class="muted">Нет участников</div>';
    const colW = 140;
    const w = Math.max(260, actors.length * colW + 40);
    const h = 92 + msgs.length * 42;
    const ax = (name) => 20 + colW / 2 + actors.indexOf(name) * colW;
    const markerId = 'sq_' + Math.random().toString(36).slice(2, 8);
    const defs = `<defs><marker id="${markerId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="currentColor" opacity="0.85"/></marker></defs>`;
    const lifelines = actors.map((a) => {
      const x = ax(a);
      return `<line x1="${x}" y1="48" x2="${x}" y2="${h - 14}" class="mmd-edge" stroke-dasharray="4,4" opacity="0.5"/><rect x="${x - 52}" y="12" width="104" height="32" rx="7" class="mmd-node-shape"/><text x="${x}" y="32" text-anchor="middle" class="mmd-node-lbl">${esc(a)}</text>`;
    });
    const msgSvgs = msgs.map((m, i) => {
      const y = 78 + i * 42;
      const x1 = ax(m.from);
      const x2 = ax(m.to);
      const dash = m.arrow.startsWith('--') ? 'stroke-dasharray="5,4"' : '';
      return `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" class="mmd-edge" stroke-width="1.6" ${dash} marker-end="url(#${markerId})"/><text x="${(x1 + x2) / 2}" y="${y - 7}" text-anchor="middle" class="mmd-edge-lbl">${esc(m.text)}</text>`;
    });
    return `<svg class="mmd-svg" viewBox="0 0 ${w} ${h}" width="${w}" style="max-width:100%;height:auto;">${defs}${lifelines.join('')}${msgSvgs.join('')}</svg>`;
  }

  function renderMermaid(src) {
    const lines = String(src || '').replace(/\r\n/g, '\n').split('\n');
    const first = (lines.find((l) => l.trim() && !l.trim().startsWith('%%')) || '').trim();
    const rest = lines.slice(lines.indexOf(lines.find((l) => l.trim() === first)) + 1);
    const flowM = first.match(/^(?:flowchart|graph)\s*(TD|TB|BT|LR|RL)?$/i);
    if (flowM) return renderFlowchart(rest, flowM[1] || 'TD');
    if (/^pie\b/i.test(first)) return renderPie(rest);
    if (/^sequenceDiagram\b/i.test(first)) return renderSequence(rest);
    return `<div class="muted">Поддерживаются диаграммы: <code>flowchart</code> / <code>graph</code>, <code>pie</code>, <code>sequenceDiagram</code>.</div>`;
  }

  function renderDiagramCard(src) {
    const svg = renderMermaid(src);
    return `<div class="mmd-card"><div class="mmd-card-hdr"><span>Диаграмма</span></div><div class="mmd-card-body">${svg}</div></div>`;
  }

  return { renderMath, renderMermaid, renderDiagramCard };
})();
