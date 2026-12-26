window.ObsMarkdown = (() => {
  function escHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function parseFrontmatter(content) {
    const norm = content.replace(/\r\n/g, '\n');
    const lines = norm.split('\n');
    if (lines[0]?.trim() !== '---') {
      return { props: null, bodyStart: 0 };
    }
    let endIdx = -1;
    for (let i = 1; i < lines.length; i++) {
      const t = lines[i].trim();
      if (t === '---' || t === '...') {
        endIdx = i;
        break;
      }
    }
    if (endIdx === -1) return { props: null, bodyStart: 0 };

    const props = {};
    let listKey = null;
    for (let i = 1; i < endIdx; i++) {
      const line = lines[i];
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      if (t.startsWith('- ') && listKey) {
        props[listKey].push(t.slice(2).trim());
        continue;
      }
      listKey = null;
      const colon = line.indexOf(':');
      if (colon > 0) {
        const key = line.slice(0, colon).trim();
        const val = line.slice(colon + 1).trim();
        if (!val) {
          listKey = key;
          props[key] = [];
        } else if (val.startsWith('[') && val.endsWith(']')) {
          props[key] = val
            .slice(1, -1)
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean);
        } else {
          props[key] = val.replace(/^["']|["']$/g, '');
        }
      }
    }
    return { props, bodyStart: endIdx + 1 };
  }

  function renderInline(text, existingPathsSet) {
    let out = escHtml(text);

    // Inline code spans preserved via placeholders
    const codeSpans = [];
    out = out.replace(/`([^`\n]+)`/g, (_, code) => {
      const idx = codeSpans.length;
      codeSpans.push(`<code>${code}</code>`);
      return `\u0000CODE${idx}\u0000`;
    });

    // Inline math $...$ (skip whitespace-padded prices like "$ 100" or lone "$100")
    const mathSpans = [];
    if (window.ObsRich?.renderMath) {
      out = out.replace(/\$([^\s$][^$\n]*?[^\s$]|[^\s$\d])\$/g, (full, expr) => {
        const idx = mathSpans.length;
        // Undo escHtml only inside math parser input
        const raw = expr.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
        mathSpans.push(window.ObsRich.renderMath(raw, false));
        return `\u0000MATH${idx}\u0000`;
      });
    }

    // Embedded media ![[img/audio]] or markdown media ![alt](url)
    const audioExtRe = /\.(webm|ogg|m4a|mp3|wav)$/i;
    out = out.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, url) => {
      const offlineUrl = window.ObsDB?.getOfflineMediaUrl?.(url);
      const safeUrl = offlineUrl || (url.startsWith('assets/') ? `/api/attachments/${url}` : url);
      if (audioExtRe.test(url)) {
        return `<figure class="md-audio-card"><div class="md-audio-lbl">${alt || 'Голосовая заметка'}</div><audio controls preload="metadata" src="${safeUrl}"></audio></figure>`;
      }
      return `<img src="${safeUrl}" alt="${alt}" loading="lazy" />`;
    });

    // External markdown links [label](url)
    out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, url) => {
      return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    });

    // Wikilinks ![[target]] or [[target|alias]]
    out = out.replace(/(!?)\[\[([^\[\]\n]+?)\]\]/g, (_, embed, inner) => {
      const parts = inner.split('|');
      const targetFull = parts[0].trim();
      const targetNote = targetFull.split('#')[0].trim();
      const label = parts[1] ? parts[1].trim() : targetFull;

      if (embed && /\.(png|jpe?g|gif|webp|svg)$/i.test(targetNote)) {
        const relAtt = targetNote.startsWith('assets/') ? targetNote : `assets/${targetNote}`;
        const src = window.ObsDB?.getOfflineMediaUrl?.(relAtt) || `/api/attachments/${relAtt}`;
        return `<img src="${src}" alt="${label}" loading="lazy" />`;
      }
      if (embed && audioExtRe.test(targetNote)) {
        const relAtt = targetNote.startsWith('assets/') ? targetNote : `assets/${targetNote}`;
        const src = window.ObsDB?.getOfflineMediaUrl?.(relAtt) || `/api/attachments/${relAtt}`;
        return `<figure class="md-audio-card"><div class="md-audio-lbl">${label}</div><audio controls preload="metadata" src="${src}"></audio></figure>`;
      }

      const norm = targetNote.replace(/\\/g, '/').replace(/\.md$/i, '').toLowerCase();
      const exists = !existingPathsSet || existingPathsSet.has(norm);
      const cls = exists ? 'wikilink' : 'wikilink missing';
      return `<a href="#" class="${cls}" data-wikilink="${escHtml(targetNote)}">${label}</a>`;
    });

    // Bold+italic, bold, italic, strikethrough (strict non-whitespace edges for single *)
    out = out.replace(/\*\*\*([^\s*\n](?:[^*\n]*[^\s*\n])?)\*\*\*/g, '<strong><em>$1</em></strong>');
    out = out.replace(/\*\*([^\s*\n](?:[^*\n]*[^\s*\n])?)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/__([^\s_\n](?:[^_\n]*[^\s_\n])?)__/g, '<strong>$1</strong>');
    out = out.replace(/\*([^\s*\n](?:[^*\n]*[^\s*\n])?)\*/g, '<em>$1</em>');
    out = out.replace(/~~([^\s~\n](?:[^~\n]*[^\s~\n])?)~~/g, '<del>$1</del>');

    // Inline #tags
    out = out.replace(
      /(^|[\s(>])#([A-Za-zА-Яа-яЁё0-9_][A-Za-zА-Яа-яЁё0-9_/\-]*)/g,
      (m, prefix, tag) => {
        if (/^\d+$/.test(tag)) return m;
        return `${prefix}<a href="#" class="inline-tag" data-tag="${tag}">#${tag}</a>`;
      }
    );

    out = out.replace(/\u0000MATH(\d+)\u0000/g, (_, idx) => mathSpans[Number(idx)] || '');
    out = out.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeSpans[Number(idx)] || '');
    return out;
  }

  function render(content, existingPathsSet, options = {}) {
    const depth = options.depth || 0;
    const notesDocsMap = options.notesDocsMap || null;
    const norm = (content || '').replace(/\r\n/g, '\n');
    const lines = norm.split('\n');
    const { props, bodyStart } = parseFrontmatter(norm);
    const html = [];

    if (depth === 0 && props && Object.keys(props).length > 0) {
      html.push('<div class="fm-card">');
      for (const [k, v] of Object.entries(props)) {
        const display = Array.isArray(v) ? v.join(', ') : String(v);
        html.push(
          `<div class="fm-row"><span class="fm-key">${escHtml(k)}</span><span>${escHtml(display)}</span></div>`
        );
      }
      html.push('</div>');
    }

    let i = bodyStart;
    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i++;
        continue;
      }

      // Display math block $$ ... $$
      if (trimmed.startsWith('$$')) {
        if (trimmed.length > 4 && trimmed.endsWith('$$')) {
          const expr = trimmed.slice(2, -2).trim();
          html.push(window.ObsRich?.renderMath ? window.ObsRich.renderMath(expr, true) : `<pre>${escHtml(expr)}</pre>`);
          i++;
          continue;
        }
        const mLines = [];
        const rest = trimmed.slice(2).trim();
        if (rest) mLines.push(rest);
        i++;
        while (i < lines.length && !lines[i].trim().endsWith('$$')) {
          mLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) {
          const last = lines[i].trim().slice(0, -2).trim();
          if (last) mLines.push(last);
          i++;
        }
        const expr = mLines.join('\n').trim();
        html.push(window.ObsRich?.renderMath ? window.ObsRich.renderMath(expr, true) : `<pre>${escHtml(expr)}</pre>`);
        continue;
      }

      // Fenced code block with Copy button (and offline Mermaid / Math rendering)
      if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
        const fence = trimmed.slice(0, 3);
        const lang = trimmed.slice(3).trim();
        const rawLines = [];
        const codeLines = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(fence)) {
          rawLines.push(lines[i]);
          codeLines.push(escHtml(lines[i]));
          i++;
        }
        i++;
        const langLow = lang.toLowerCase();
        if (langLow === 'mermaid' && window.ObsRich?.renderDiagramCard) {
          html.push(window.ObsRich.renderDiagramCard(rawLines.join('\n')));
        } else if ((langLow === 'math' || langLow === 'latex') && window.ObsRich?.renderMath) {
          html.push(window.ObsRich.renderMath(rawLines.join('\n'), true));
        } else {
          html.push(
            `<div class="md-code-block"><div class="md-code-hdr"><span>${escHtml(lang || 'code')}</span><button type="button" class="md-copy-btn">Копировать</button></div><pre><code class="lang-${escHtml(lang)}">${codeLines.join('\n')}</code></pre></div>`
          );
        }
        continue;
      }

      // Multi-column :::columns ... :::col ... ::: block
      if (trimmed === ':::columns') {
        i++;
        const cols = [[]];
        const colOffsets = [(options.lineOffset || 0) + i];
        while (i < lines.length && lines[i].trim() !== ':::') {
          if (lines[i].trim() === ':::col') {
            cols.push([]);
            colOffsets.push((options.lineOffset || 0) + i + 1);
          } else {
            cols[cols.length - 1].push(lines[i]);
          }
          i++;
        }
        i++;
        const colsHtml = cols
          .map(
            (colLines, cIdx) =>
              `<div class="md-col">${render(colLines.join('\n'), existingPathsSet, { ...options, depth: depth + 1, lineOffset: colOffsets[cIdx] })}</div>`
          )
          .join('');
        html.push(`<div class="md-columns">${colsHtml}</div>`);
        continue;
      }

      // Standalone note transclusion ![[NoteName]] (when not an image)
      const transMatch = trimmed.match(/^!\[\[([^\[\]\n]+?)\]\]$/);
      if (transMatch && depth < 2) {
        const inner = transMatch[1];
        const targetRaw = inner.split('|')[0].split('#')[0].trim();
        if (!/\.(png|jpe?g|gif|webp|svg|webm|ogg|m4a|mp3|wav)$/i.test(targetRaw)) {
          const normKey = targetRaw.replace(/\\/g, '/').replace(/\.md$/i, '').toLowerCase();
          const targetDoc = notesDocsMap?.get(normKey);
          if (targetDoc && targetDoc.content) {
            const excerpt = targetDoc.content.replace(/\r\n/g, '\n').split('\n').slice(0, 24).join('\n');
            const renderedBody = render(excerpt, existingPathsSet, { ...options, depth: depth + 1, lineOffset: 0, disableTaskToggle: true });
            html.push(
              `<div class="md-transclude"><div class="md-transclude-hdr"><a href="#" class="wikilink" data-wikilink="${escHtml(targetRaw)}">${escHtml(targetDoc.meta?.title || targetRaw)}</a><span class="muted">Встроенная заметка</span></div><div class="md-transclude-body">${renderedBody}</div></div>`
            );
            i++;
            continue;
          }
        }
      }

      // Toggle <details> block (recursive Markdown inside spoiler)
      if (trimmed.startsWith('<details')) {
        const isOpen = trimmed.includes('open');
        i++;
        const bodyStartIdx = i;
        let summary = 'Подробнее';
        const bodyRawLines = [];
        while (i < lines.length && !lines[i].trim().startsWith('</details>')) {
          const inner = lines[i].trim();
          const sumM = inner.match(/^<summary>(.*)<\/summary>$/);
          if (sumM) {
            summary = sumM[1];
            bodyRawLines.push('');
          } else {
            bodyRawLines.push(lines[i]);
          }
          i++;
        }
        i++;
        const toggleBodyHtml =
          depth < 3
            ? render(bodyRawLines.join('\n'), existingPathsSet, {
                ...options,
                depth: depth + 1,
                lineOffset: (options.lineOffset || 0) + bodyStartIdx
              })
            : bodyRawLines.filter(Boolean).map((l) => renderInline(l, existingPathsSet)).join('<br/>');
        html.push(
          `<details class="md-toggle" ${isOpen ? 'open' : ''}><summary>${renderInline(
            summary,
            existingPathsSet
          )}</summary><div class="md-toggle-body">${toggleBodyHtml}</div></details>`
        );
        continue;
      }

      // Headings
      const hMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (hMatch) {
        const level = hMatch[1].length;
        const id = `h-${i + 1}`;
        html.push(`<h${level} id="${id}">${renderInline(hMatch[2], existingPathsSet)}</h${level}>`);
        i++;
        continue;
      }

      // Horizontal rule
      if (/^([-*_])\1{2,}$/.test(trimmed)) {
        html.push('<hr />');
        i++;
        continue;
      }

      // Callout or Blockquote
      if (trimmed.startsWith('>')) {
        const calloutMatch = trimmed.match(/^>\s*\[!([a-zA-Z]+)\]\s*(.*)$/);
        if (calloutMatch) {
          const kind = calloutMatch[1].toLowerCase();
          const title = calloutMatch[2] || kind;
          const bodyLines = [];
          i++;
          while (i < lines.length && lines[i].trim().startsWith('>')) {
            bodyLines.push(lines[i].trim().replace(/^>\s?/, ''));
            i++;
          }
          html.push(
            `<div class="callout ${escHtml(kind)}"><div class="callout-title">${escHtml(title)}</div><div>${bodyLines
              .map((l) => renderInline(l, existingPathsSet))
              .join('<br/>')}</div></div>`
          );
          continue;
        }
        const quoteLines = [];
        while (i < lines.length && lines[i].trim().startsWith('>')) {
          quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
          i++;
        }
        html.push(
          `<blockquote>${quoteLines
            .map((l) => renderInline(l, existingPathsSet))
            .join('<br/>')}</blockquote>`
        );
        continue;
      }

      // Markdown table
      if (
        line.includes('|') &&
        i + 1 < lines.length &&
        /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
      ) {
        const parseRow = (r) =>
          r
            .trim()
            .replace(/^\|/, '')
            .replace(/\|$/, '')
            .split('|')
            .map((c) => c.trim());
        const headers = parseRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          rows.push(parseRow(lines[i]));
          i++;
        }
        html.push('<table><thead><tr>');
        for (const h of headers) {
          html.push(`<th>${renderInline(h, existingPathsSet)}</th>`);
        }
        html.push('</tr></thead><tbody>');
        for (const r of rows) {
          html.push('<tr>');
          for (let c = 0; c < headers.length; c++) {
            html.push(`<td>${renderInline(r[c] || '', existingPathsSet)}</td>`);
          }
          html.push('</tr>');
        }
        html.push('</tbody></table>');
        continue;
      }

      // Lists & Task Checklists
      if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
        const isOrdered = /^\s*\d+[.)]\s+/.test(line);
        html.push(isOrdered ? '<ol>' : '<ul>');
        while (i < lines.length && /^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[i])) {
          const cur = lines[i];
          const taskM = cur.match(/^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+(.*)$/);
          if (taskM) {
            const checked = taskM[1] !== ' ';
            const cls = checked ? 'task-done' : '';
            const absLine = (options.lineOffset || 0) + i;
            const cbAttr = options.disableTaskToggle ? 'disabled' : `data-task-line="${absLine}"`;
            html.push(
              `<li class="task-line"><input type="checkbox" ${cbAttr} ${
                checked ? 'checked' : ''
              } /><span class="${cls}">${renderInline(taskM[2], existingPathsSet)}</span></li>`
            );
          } else {
            const textPart = cur.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '');
            html.push(`<li>${renderInline(textPart, existingPathsSet)}</li>`);
          }
          i++;
        }
        html.push(isOrdered ? '</ol>' : '</ul>');
        continue;
      }

      // Paragraph
      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,6}\s|```|~~~|:::columns|>|[-*_]{3,}$|\s*(?:[-*+]|\d+[.)])\s+)/.test(lines[i])
      ) {
        pLines.push(renderInline(lines[i], existingPathsSet));
        i++;
      }
      html.push(`<p>${pLines.join('<br/>')}</p>`);
    }

    return html.join('\n');
  }

  function extractLocalMeta(path, content) {
    const { props, bodyStart } = parseFrontmatter(content || '');
    const norm = (content || '').replace(/\r\n/g, '\n');
    const lines = norm.split('\n');
    const tags = new Set();
    if (props) {
      const tVal = props.tags || props.tag;
      if (Array.isArray(tVal)) tVal.forEach((t) => tags.add(String(t).replace(/^#/, '')));
      else if (typeof tVal === 'string')
        tVal.split(',').forEach((t) => t.trim() && tags.add(t.trim().replace(/^#/, '')));
    }
    const links = new Set();
    const headings = [];
    let tasksTotal = 0;
    let tasksDone = 0;
    let wordCount = 0;
    let inFence = false;

    for (let i = bodyStart; i < lines.length; i++) {
      const l = lines[i];
      if (l.trim().startsWith('```') || l.trim().startsWith('~~~')) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      wordCount += l.trim() ? l.trim().split(/\s+/).length : 0;
      const hm = l.match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (hm) headings.push({ level: hm[1].length, text: hm[2].trim(), line: i + 1 });
      const tm = l.match(/^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+/);
      if (tm) {
        tasksTotal++;
        if (tm[1] !== ' ') tasksDone++;
      }
      const noCode = l.replace(/`[^`\n]+`/g, ' ');
      for (const m of noCode.matchAll(/!?\[\[([^\[\]\n]+?)\]\]/g)) {
        const tgt = m[1].split('|')[0].split('#')[0].trim().replace(/\\/g, '/');
        if (tgt) links.add(tgt);
      }
      for (const m of noCode.matchAll(/(?:^|[\s(\[,;])#([A-Za-zА-Яа-яЁё0-9_][A-Za-zА-Яа-яЁё0-9_/\-]*)/g)) {
        if (!/^\d+$/.test(m[1])) tags.add(m[1]);
      }
    }

    const title = path.split('/').pop().replace(/\.md$/i, '');
    const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    return {
      path,
      title,
      folder,
      tags: Array.from(tags),
      aliases: [],
      links: Array.from(links),
      headings,
      tasks_total: tasksTotal,
      tasks_done: tasksDone,
      word_count: wordCount,
      properties: props || {},
      hash: null,
      updated_at: Date.now(),
      created_at: Date.now()
    };
  }

  return { render, parseFrontmatter, extractLocalMeta, escHtml };
})();
