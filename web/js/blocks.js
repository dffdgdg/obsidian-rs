window.ObsBlocks = (() => {
  let docState = { propOrder: [], props: {}, blocks: [] };
  let activeBlockId = null;
  let onChangeCallback = null;
  let slashState = { open: false, blockId: null, query: '', slashStart: 0, selectedIdx: 0 };
  let acState = { open: false, blockId: null, type: null, startIdx: 0, items: [], selectedIdx: 0 };
  let blockMenuId = null;
  let dragSrcId = null;
  let containerEl = null;

  const SLASH_COMMANDS = [
    { id: 'paragraph', group: 'Текст и списки', icon: 'type', label: 'Текст', desc: 'Обычный абзац', kw: 'text p абзац' },
    { id: 'h1', group: 'Текст и списки', icon: 'heading1', label: 'Заголовок 1', desc: 'Крупный раздел (#)', kw: 'h1 heading заголовок 1' },
    { id: 'h2', group: 'Текст и списки', icon: 'heading2', label: 'Заголовок 2', desc: 'Средний раздел (##)', kw: 'h2 heading заголовок 2' },
    { id: 'h3', group: 'Текст и списки', icon: 'heading3', label: 'Заголовок 3', desc: 'Подзаголовок (###)', kw: 'h3 heading заголовок 3' },
    { id: 'todo', group: 'Текст и списки', icon: 'checkSquare', label: 'Список задач', desc: 'Чекбокс - [ ]', kw: 'todo task чекбокс задача' },
    { id: 'bullet', group: 'Текст и списки', icon: 'list', label: 'Маркированный список', desc: 'Пункты с точками', kw: 'bullet ul список' },
    { id: 'numbered', group: 'Текст и списки', icon: 'listOrdered', label: 'Нумерованный список', desc: '1. 2. 3.', kw: 'numbered ol номер' },
    { id: 'toggle', group: 'Структура', icon: 'toggleRight', label: 'Сворачиваемый блок', desc: 'Toggle / спойлер', kw: 'toggle details спойлер скрытый' },
    { id: 'callout', group: 'Структура', icon: 'alertCircle', label: 'Выноска (Callout)', desc: 'Подсвеченная заметка', kw: 'callout note tip выноска' },
    { id: 'quote', group: 'Структура', icon: 'quote', label: 'Цитата', desc: 'Блок цитаты (>)', kw: 'quote цитата' },
    { id: 'columns', group: 'Структура', icon: 'columns', label: '2 колонки', desc: 'Две колонки рядом', kw: 'columns split колонки' },
    { id: 'table', group: 'Структура', icon: 'table', label: 'Таблица', desc: 'Интерактивная сетка', kw: 'table таблица' },
    { id: 'divider', group: 'Структура', icon: 'minus', label: 'Разделитель', desc: 'Горизонтальная линия', kw: 'divider hr линия' },
    { id: 'code', group: 'Вставка и код', icon: 'code', label: 'Блок кода', desc: 'Фрагмент кода', kw: 'code snippet код' },
    { id: 'diagram', group: 'Вставка и код', icon: 'network', label: 'Диаграмма (Mermaid)', desc: 'Блок-схема, pie, sequence', kw: 'mermaid diagram chart схема диаграмма' },
    { id: 'math', group: 'Вставка и код', icon: 'hash', label: 'Формула (LaTeX)', desc: 'Формула оффлайн', kw: 'math latex formula формула' },
    { id: 'wikilink', group: 'Вставка и код', icon: 'link2', label: 'Ссылка [[ ]]', desc: 'Связать с заметкой', kw: 'link wikilink ссылка' },
    { id: 'transclude', group: 'Вставка и код', icon: 'fileText', label: 'Встроить заметку ![[ ]]', desc: 'Превью заметки внутри', kw: 'embed transclude встроить превью' },
    { id: 'today', group: 'Вставка и код', icon: 'calendar', label: 'Сегодняшняя дата', desc: 'Вставить YYYY-MM-DD', kw: 'date today дата сегодня' }
  ];

  function uid() {
    return 'b_' + Math.random().toString(36).slice(2, 10);
  }

  function makeBlock(type, extra = {}) {
    return {
      id: uid(),
      type,
      text: '',
      checked: false,
      indent: 0,
      kind: 'note',
      title: '',
      lang: '',
      summary: 'Подробнее',
      open: true,
      rows: [
        ['Колонка 1', 'Колонка 2'],
        ['', '']
      ],
      src: '',
      alt: '',
      colLeft: '',
      colRight: '',
      ...extra
    };
  }

  // --- Markdown <-> Blocks Parser / Serializer ---
  function parseMarkdownToDoc(raw) {
    const norm = (raw || '').replace(/\r\n/g, '\n');
    const lines = norm.split('\n');
    const propOrder = [];
    const props = {};
    let idx = 0;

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
          const col = line.indexOf(':');
          if (col > 0) {
            const key = line.slice(0, col).trim();
            const val = line.slice(col + 1).trim();
            if (!propOrder.includes(key)) propOrder.push(key);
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
        idx = endIdx + 1;
        while (idx < lines.length && !lines[idx].trim()) idx++;
      }
    }

    const blocks = [];
    while (idx < lines.length) {
      const line = lines[idx];
      const trimmed = line.trim();

      if (!trimmed) {
        idx++;
        continue;
      }

      // Fenced code block
      if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
        const fence = trimmed.slice(0, 3);
        const lang = trimmed.slice(3).trim();
        idx++;
        const codeLines = [];
        while (idx < lines.length && !lines[idx].trim().startsWith(fence)) {
          codeLines.push(lines[idx]);
          idx++;
        }
        idx++;
        blocks.push(makeBlock('code', { lang, text: codeLines.join('\n') }));
        continue;
      }

      // Toggle <details>
      if (trimmed.startsWith('<details')) {
        const isOpen = trimmed.includes('open');
        idx++;
        let summary = 'Подробнее';
        const bodyLines = [];
        while (idx < lines.length && !lines[idx].trim().startsWith('</details>')) {
          const inner = lines[idx].trim();
          const sumMatch = inner.match(/^<summary>(.*)<\/summary>$/);
          if (sumMatch) {
            summary = sumMatch[1];
          } else {
            bodyLines.push(lines[idx]);
          }
          idx++;
        }
        idx++;
        blocks.push(makeBlock('toggle', { summary, text: bodyLines.join('\n').trim(), open: isOpen }));
        continue;
      }

      // Multi-column :::columns ... :::col ... :::
      if (trimmed === ':::columns') {
        idx++;
        const cols = [[]];
        while (idx < lines.length && lines[idx].trim() !== ':::') {
          if (lines[idx].trim() === ':::col') cols.push([]);
          else cols[cols.length - 1].push(lines[idx]);
          idx++;
        }
        idx++;
        blocks.push(
          makeBlock('columns', {
            colLeft: (cols[0] || []).join('\n').trim(),
            colRight: (cols[1] || []).join('\n').trim()
          })
        );
        continue;
      }

      // Divider
      if (/^([-*_])\1{2,}$/.test(trimmed)) {
        blocks.push(makeBlock('divider'));
        idx++;
        continue;
      }

      // Headings
      const hM = line.match(/^(#{1,3})\s+(.*)$/);
      if (hM) {
        const level = hM[1].length;
        blocks.push(makeBlock(`h${level}`, { text: hM[2].trim() }));
        idx++;
        continue;
      }
      const h4M = line.match(/^#{4,6}\s+(.*)$/);
      if (h4M) {
        blocks.push(makeBlock('h3', { text: h4M[1].trim() }));
        idx++;
        continue;
      }

      // Image standalone line
      const imgM = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
      if (imgM) {
        blocks.push(makeBlock('image', { alt: imgM[1], src: imgM[2] }));
        idx++;
        continue;
      }

      // Callout or Quote
      if (trimmed.startsWith('>')) {
        const callM = trimmed.match(/^>\s*\[!([a-zA-Z]+)\]\s*(.*)$/);
        if (callM) {
          const kind = callM[1].toLowerCase();
          const title = callM[2] || '';
          idx++;
          const body = [];
          while (idx < lines.length && lines[idx].trim().startsWith('>')) {
            body.push(lines[idx].trim().replace(/^>\s?/, ''));
            idx++;
          }
          blocks.push(makeBlock('callout', { kind, title, text: body.join('\n') }));
          continue;
        }
        const qLines = [];
        while (idx < lines.length && lines[idx].trim().startsWith('>')) {
          qLines.push(lines[idx].trim().replace(/^>\s?/, ''));
          idx++;
        }
        blocks.push(makeBlock('quote', { text: qLines.join('\n') }));
        continue;
      }

      // Table
      if (
        line.includes('|') &&
        idx + 1 < lines.length &&
        /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[idx + 1])
      ) {
        const parseRow = (r) =>
          r
            .trim()
            .replace(/^\|/, '')
            .replace(/\|$/, '')
            .split('|')
            .map((c) => c.trim());
        const rows = [parseRow(line)];
        idx += 2;
        while (idx < lines.length && lines[idx].includes('|') && lines[idx].trim()) {
          rows.push(parseRow(lines[idx]));
          idx++;
        }
        blocks.push(makeBlock('table', { rows }));
        continue;
      }

      // Todo / Bullet / Numbered list item (one block per list item for Notion drag/reorder/checkboxes)
      const todoM = line.match(/^(\s*)[-*+]\s+\[([ xX])\]\s*(.*)$/);
      if (todoM) {
        const indent = Math.min(4, Math.floor(todoM[1].length / 2));
        blocks.push(makeBlock('todo', { checked: todoM[2] !== ' ', indent, text: todoM[3] }));
        idx++;
        continue;
      }
      const ulM = line.match(/^(\s*)[-*+]\s+(.*)$/);
      if (ulM) {
        const indent = Math.min(4, Math.floor(ulM[1].length / 2));
        blocks.push(makeBlock('bullet', { indent, text: ulM[2] }));
        idx++;
        continue;
      }
      const olM = line.match(/^(\s*)\d+[.)]\s+(.*)$/);
      if (olM) {
        const indent = Math.min(4, Math.floor(olM[1].length / 2));
        blocks.push(makeBlock('numbered', { indent, text: olM[2] }));
        idx++;
        continue;
      }

      // Paragraph
      const pLines = [];
      while (
        idx < lines.length &&
        lines[idx].trim() &&
        !/^(#{1,6}\s|```|~~~|:::columns|>|<details|[-*_]{3,}$|\s*(?:[-*+]|\d+[.)])\s+|!\[[^\]]*\]\([^)]+\)$)/.test(
          lines[idx]
        ) &&
        !(
          lines[idx].includes('|') &&
          idx + 1 < lines.length &&
          /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[idx + 1])
        )
      ) {
        pLines.push(lines[idx]);
        idx++;
      }
      blocks.push(makeBlock('paragraph', { text: pLines.join('\n') }));
    }

    if (blocks.length === 0) {
      blocks.push(makeBlock('paragraph', { text: '' }));
    }

    return { propOrder, props, blocks };
  }

  function serializeDocToMarkdown(doc) {
    const out = [];

    if (doc.propOrder.length > 0) {
      out.push('---');
      for (const k of doc.propOrder) {
        if (!(k in doc.props)) continue;
        const v = doc.props[k];
        if (Array.isArray(v)) {
          out.push(`${k}: [${v.join(', ')}]`);
        } else {
          out.push(`${k}: ${v}`);
        }
      }
      out.push('---');
      out.push('');
    }

    const listTypes = new Set(['todo', 'bullet', 'numbered']);
    let olCounterByIndent = {};

    for (let i = 0; i < doc.blocks.length; i++) {
      const b = doc.blocks[i];
      const prev = i > 0 ? doc.blocks[i - 1] : null;
      const isList = listTypes.has(b.type);
      const prevIsList = prev && listTypes.has(prev.type);

      if (i > 0 && !(isList && prevIsList && prev.type === b.type)) {
        out.push('');
      }
      if (b.type !== 'numbered') olCounterByIndent = {};

      const pad = '  '.repeat(b.indent || 0);
      switch (b.type) {
        case 'h1':
          out.push(`# ${b.text}`);
          break;
        case 'h2':
          out.push(`## ${b.text}`);
          break;
        case 'h3':
          out.push(`### ${b.text}`);
          break;
        case 'todo':
          out.push(`${pad}- [${b.checked ? 'x' : ' '}] ${b.text}`);
          break;
        case 'bullet':
          out.push(`${pad}- ${b.text}`);
          break;
        case 'numbered': {
          const ind = b.indent || 0;
          olCounterByIndent[ind] = (olCounterByIndent[ind] || 0) + 1;
          out.push(`${pad}${olCounterByIndent[ind]}. ${b.text}`);
          break;
        }
        case 'quote':
          out.push(
            (b.text || '')
              .split('\n')
              .map((l) => `> ${l}`)
              .join('\n')
          );
          break;
        case 'callout': {
          const titlePart = b.title ? ` ${b.title}` : '';
          out.push(`> [!${b.kind || 'note'}]${titlePart}`);
          for (const l of (b.text || '').split('\n')) {
            out.push(`> ${l}`);
          }
          break;
        }
        case 'toggle':
          out.push(`<details${b.open ? ' open' : ''}>`);
          out.push(`<summary>${b.summary || 'Подробнее'}</summary>`);
          out.push('');
          out.push(b.text || '');
          out.push('</details>');
          break;
        case 'code':
          out.push(`\`\`\`${b.lang || ''}`);
          out.push(b.text || '');
          out.push('```');
          break;
        case 'table': {
          const rows = b.rows && b.rows.length ? b.rows : [['Колонка 1', 'Колонка 2']];
          const cols = Math.max(...rows.map((r) => r.length), 1);
          const fmtRow = (r) =>
            `| ${Array.from({ length: cols }, (_, c) => (r[c] || '').replace(/\|/g, '\\|')).join(' | ')} |`;
          out.push(fmtRow(rows[0]));
          out.push(`| ${Array.from({ length: cols }, () => '---').join(' | ')} |`);
          for (let r = 1; r < rows.length; r++) {
            out.push(fmtRow(rows[r]));
          }
          break;
        }
        case 'image':
          out.push(`![${b.alt || 'image'}](${b.src || ''})`);
          break;
        case 'columns':
          out.push(':::columns');
          out.push(b.colLeft || '');
          out.push(':::col');
          out.push(b.colRight || '');
          out.push(':::');
          break;
        case 'divider':
          out.push('---');
          break;
        default:
          out.push(b.text || '');
      }
    }

    return out.join('\n') + '\n';
  }

  // --- Inline Rich Rendering for Unfocused Text Blocks ---
  function renderInlineHtml(text) {
    if (!text) return '<span class="blk-placeholder">Нажмите, чтобы писать, или введите / для команд...</span>';
    const esc = window.ObsMarkdown.escHtml;
    const existingSet = new Set();
    for (const n of window.ObsApp?.getNotesMetaList() || []) {
      existingSet.add(n.path.replace(/\.md$/i, '').toLowerCase());
      existingSet.add(n.title.toLowerCase());
      for (const a of n.aliases || []) existingSet.add(a.toLowerCase());
    }

    const trimmed = text.trim();
    const transM = trimmed.match(/^!\[\[([^\[\]\n]+?)\]\]$/);
    if (transM) {
      const targetRaw = transM[1].split('|')[0].split('#')[0].trim();
      if (!/\.(png|jpe?g|gif|webp|svg|webm|ogg|m4a|mp3|wav)$/i.test(targetRaw)) {
        const docsMap = window.ObsApp?.getNotesDocsMap?.();
        const normKey = targetRaw.replace(/\\/g, '/').replace(/\.md$/i, '').toLowerCase();
        const targetDoc = docsMap?.get(normKey);
        if (targetDoc && targetDoc.content) {
          const excerpt = targetDoc.content.replace(/\r\n/g, '\n').split('\n').slice(0, 14).join('\n');
          const rendered = window.ObsMarkdown.render(excerpt, existingSet, {
            notesDocsMap: docsMap,
            depth: 1,
            disableTaskToggle: true
          });
          return `<div class="md-transclude"><div class="md-transclude-hdr"><a href="#" class="wikilink" data-wikilink="${esc(targetRaw)}">${esc(targetDoc.meta?.title || targetRaw)}</a><span class="muted">Встроенная заметка</span></div><div class="md-transclude-body">${rendered}</div></div>`;
        }
      }
    }

    return text
      .split('\n')
      .map((line) => {
        const tokens = parseInlineTokens(line);
        let pos = 0;
        let out = '';
        const pushPlain = (segment) => {
          if (!segment) return;
          let p = esc(segment);
          p = p.replace(/(^|[\s(>])#([A-Za-zА-Яа-яЁё0-9_][A-Za-zА-Яа-яЁё0-9_/\-]*)/g, (m, pfx, tag) =>
            /^\d+$/.test(tag) ? m : `${pfx}<a href="#" class="inline-tag" data-tag="${tag}">#${tag}</a>`
          );
          out += p;
        };
        for (const t of tokens) {
          if (t.start > pos) pushPlain(line.slice(pos, t.start));
          if (t.type === 'code') {
            out += `<span class="lp-tok lp-code"><span class="lp-mark">\`</span><code>${esc(t.inner)}</code><span class="lp-mark">\`</span></span>`;
          } else if (t.type === 'math') {
            out += window.ObsRich?.renderMath ? window.ObsRich.renderMath(t.inner, false) : esc(t.pre + t.inner + t.post);
          } else if (t.type === 'link') {
            out += `<a href="${esc(t.url)}" target="_blank" rel="noopener noreferrer">${esc(t.inner)}</a>`;
          } else if (t.type === 'wikilink') {
            const [tFull, alias] = t.inner.split('|');
            const tNote = tFull.split('#')[0].trim();
            const norm = tNote.replace(/\\/g, '/').replace(/\.md$/i, '').toLowerCase();
            const exists = existingSet.size === 0 || existingSet.has(norm);
            out += `<span class="lp-tok lp-wikilink"><span class="lp-mark">[[</span><a href="#" class="wikilink ${exists ? '' : 'missing'}" data-wikilink="${esc(tNote)}">${esc(alias ? alias.trim() : tFull)}</a><span class="lp-mark">]]</span></span>`;
          } else if (t.type === 'bolditalic') {
            out += `<span class="lp-tok lp-bolditalic"><span class="lp-mark">***</span><strong><em>${esc(t.inner)}</em></strong><span class="lp-mark">***</span></span>`;
          } else if (t.type === 'bold') {
            out += `<span class="lp-tok lp-bold"><span class="lp-mark">${esc(t.pre)}</span><strong>${esc(t.inner)}</strong><span class="lp-mark">${esc(t.post)}</span></span>`;
          } else if (t.type === 'italic') {
            out += `<span class="lp-tok lp-italic"><span class="lp-mark">*</span><em>${esc(t.inner)}</em><span class="lp-mark">*</span></span>`;
          } else if (t.type === 'strike') {
            out += `<span class="lp-tok lp-strike"><span class="lp-mark">~~</span><del>${esc(t.inner)}</del><span class="lp-mark">~~</span></span>`;
          }
          pos = t.end;
        }
        if (pos < line.length) pushPlain(line.slice(pos));
        return out || '&nbsp;';
      })
      .join('<br/>');
  }

  // --- Token-level Live Preview Engine (single-pass parser, zero regex collision!) ---
  const LIVE_TEXT_TYPES = ['paragraph', 'h1', 'h2', 'h3', 'todo', 'bullet', 'numbered', 'quote'];

  function parseInlineTokens(text) {
    const tokens = [];
    const src = text || '';
    let i = 0;
    const patterns = [
      { type: 'code', re: /^`([^`\n]+)`/, pre: '`', post: '`' },
      { type: 'math', re: /^\$([^\s$][^$\n]*?[^\s$]|[^\s$\d])\$/, pre: '$', post: '$' },
      { type: 'link', re: /^\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/, pre: '[', post: ')' },
      { type: 'wikilink', re: /^\[\[([^\[\]\n]+?)\]\]/, pre: '[[', post: ']]' },
      { type: 'bolditalic', re: /^\*\*\*([^\s*\n](?:[^*\n]*[^\s*\n])?)\*\*\*/, pre: '***', post: '***' },
      { type: 'bold', re: /^\*\*([^\s*\n](?:[^*\n]*[^\s*\n])?)\*\*/, pre: '**', post: '**' },
      { type: 'bold', re: /^__([^\s_\n](?:[^_\n]*[^\s_\n])?)__/, pre: '__', post: '__' },
      { type: 'strike', re: /^~~([^\s~\n](?:[^~\n]*[^\s~\n])?)~~/, pre: '~~', post: '~~' },
      { type: 'italic', re: /^\*([^\s*\n](?:[^*\n]*[^\s*\n])?)\*/, pre: '*', post: '*' }
    ];
    while (i < src.length) {
      let matched = false;
      const slice = src.slice(i);
      for (const p of patterns) {
        const m = slice.match(p.re);
        if (m) {
          if (p.type === 'link') {
            tokens.push({ start: i, end: i + m[0].length, type: 'link', pre: '[', inner: m[1], url: m[2], post: `](${m[2]})` });
          } else if (p.type === 'math' && !window.ObsRich?.renderMath) {
            continue;
          } else {
            tokens.push({ start: i, end: i + m[0].length, type: p.type, pre: p.pre, inner: m[1], post: p.post });
          }
          i += m[0].length;
          matched = true;
          break;
        }
      }
      if (!matched) i += 1;
    }
    return tokens;
  }

  function activeTokenKey(tokens, selStart, selEnd) {
    const active = tokens.filter((t) => selEnd >= t.start && selStart <= t.end);
    return active.map((t) => `${t.start}:${t.end}`).join(',');
  }

  function renderLiveBlockHtml(text, selStart, selEnd) {
    const esc = window.ObsMarkdown.escHtml;
    const src = text || '';
    if (!src) return '';
    const tokens = parseInlineTokens(src);
    let pos = 0;
    let out = '';
    for (const t of tokens) {
      if (t.start > pos) out += esc(src.slice(pos, t.start));
      const isOpen = selEnd >= t.start && selStart <= t.end;
      if (isOpen) {
        out += `<span class="lp-live-open lp-${t.type}"><span class="lp-live-m">${esc(t.pre)}</span>${esc(t.inner)}<span class="lp-live-m">${esc(t.post)}</span></span>`;
      } else if (t.type === 'link') {
        out += `<span class="lp-live-closed lp-link" data-md-pre="[" data-md-post="${esc(t.post)}">${esc(t.inner)}</span>`;
      } else if (t.type === 'math') {
        out += `<span class="lp-live-closed lp-math" data-md-pre="$" data-md-post="$">${esc(t.inner)}</span>`;
      } else {
        out += `<span class="lp-live-closed lp-${t.type}" data-md-pre="${esc(t.pre)}" data-md-post="${esc(t.post)}">${esc(t.inner)}</span>`;
      }
      pos = t.end;
    }
    if (pos < src.length) out += esc(src.slice(pos));
    return out;
  }

  function readLiveText(node) {
    if (!node) return '';
    if (node.nodeType === 3) return node.nodeValue || '';
    if (node.nodeType !== 1) return '';
    if (node.tagName === 'BR') return '\n';
    const pre = node.getAttribute?.('data-md-pre') || '';
    const post = node.getAttribute?.('data-md-post') || '';
    let inner = '';
    for (const ch of node.childNodes) inner += readLiveText(ch);
    return pre + inner + post;
  }

  function domPointToRawOffset(root, targetNode, targetOffset) {
    let total = 0;
    let found = false;
    function walk(node) {
      if (found) return;
      if (node === targetNode) {
        if (node.nodeType === 3) {
          total += targetOffset;
        } else {
          for (let i = 0; i < targetOffset && i < node.childNodes.length; i++) {
            total += readLiveText(node.childNodes[i]).length;
          }
        }
        found = true;
        return;
      }
      if (node.nodeType === 3) {
        total += (node.nodeValue || '').length;
      } else if (node.nodeType === 1) {
        if (node.tagName === 'BR') {
          total += 1;
          return;
        }
        const pre = node.getAttribute?.('data-md-pre') || '';
        const post = node.getAttribute?.('data-md-post') || '';
        total += pre.length;
        for (const ch of node.childNodes) {
          walk(ch);
          if (found) return;
        }
        total += post.length;
      }
    }
    walk(root);
    return total;
  }

  function getLiveSelection(root) {
    const sel = window.getSelection?.();
    if (!sel || sel.rangeCount === 0) return { start: 0, end: 0 };
    const range = sel.getRangeAt(0);
    if (!root.contains(range.startContainer) && range.startContainer !== root) return { start: 0, end: 0 };
    const a = domPointToRawOffset(root, range.startContainer, range.startOffset);
    const b = domPointToRawOffset(root, range.endContainer, range.endOffset);
    return a <= b ? { start: a, end: b } : { start: b, end: a };
  }

  function rawOffsetToDomPoint(root, rawTarget) {
    let remaining = Math.max(0, rawTarget);
    let lastPoint = { node: root, offset: root.childNodes.length };
    function walk(node) {
      if (node.nodeType === 3) {
        const len = (node.nodeValue || '').length;
        lastPoint = { node, offset: len };
        if (remaining <= len) return { node, offset: remaining };
        remaining -= len;
        return null;
      }
      if (node.nodeType === 1) {
        if (node.tagName === 'BR') {
          if (remaining <= 1) return { node: node.parentNode, offset: Array.prototype.indexOf.call(node.parentNode.childNodes, node) + remaining };
          remaining -= 1;
          return null;
        }
        const pre = node.getAttribute?.('data-md-pre') || '';
        const post = node.getAttribute?.('data-md-post') || '';
        if (pre.length > 0 && remaining <= pre.length) {
          remaining = 0;
        } else {
          remaining -= pre.length;
        }
        for (const ch of node.childNodes) {
          const hit = walk(ch);
          if (hit) return hit;
        }
        remaining = Math.max(0, remaining - post.length);
      }
      return null;
    }
    return walk(root) || lastPoint;
  }

  function setLiveSelection(root, start, end = start) {
    const sel = window.getSelection?.();
    if (!sel) return;
    const p1 = rawOffsetToDomPoint(root, start);
    const p2 = rawOffsetToDomPoint(root, end);
    try {
      const range = document.createRange();
      range.setStart(p1.node, Math.min(p1.offset, p1.node.nodeType === 3 ? p1.node.length : p1.node.childNodes.length));
      range.setEnd(p2.node, Math.min(p2.offset, p2.node.nodeType === 3 ? p2.node.length : p2.node.childNodes.length));
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {}
  }

  function syncLiveTokens(el, block, force = false) {
    if (!el || !block) return;
    const sel = getLiveSelection(el);
    const tokens = parseInlineTokens(block.text || '');
    const nextKey = activeTokenKey(tokens, sel.start, sel.end);
    if (!force && el.dataset.liveKey === nextKey) return;
    el.innerHTML = renderLiveBlockHtml(block.text || '', sel.start, sel.end);
    el.dataset.liveKey = nextKey;
    setLiveSelection(el, sel.start, sel.end);
  }

  function useLiveEditor(blockType) {
    return !isMobileViewport() && LIVE_TEXT_TYPES.includes(blockType);
  }

  function autoGrow(ta) {
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.max(24, ta.scrollHeight) + 'px';
  }

  let undoStack = [];
  let redoStack = [];
  let lastSnapshotMd = '';
  let snapTimer = null;
  let isApplyingHistory = false;
  const MAX_HISTORY = 60;

  function flushHistorySnapshot(md) {
    if (snapTimer) {
      clearTimeout(snapTimer);
      snapTimer = null;
    }
    if (typeof md === 'string' && md !== lastSnapshotMd) {
      undoStack.push(lastSnapshotMd);
      if (undoStack.length > MAX_HISTORY) undoStack.shift();
      redoStack = [];
      lastSnapshotMd = md;
    }
  }

  function applyHistoryMd(md) {
    isApplyingHistory = true;
    try {
      docState = parseMarkdownToDoc(md);
      lastSnapshotMd = md;
      activeBlockId = null;
      closeSlashMenu();
      closeBlockAc();
      renderBlocks();
      if (onChangeCallback) onChangeCallback(md);
    } finally {
      isApplyingHistory = false;
    }
  }

  function undo() {
    flushHistorySnapshot(serializeDocToMarkdown(docState));
    if (undoStack.length === 0) return false;
    const cur = serializeDocToMarkdown(docState);
    redoStack.push(cur);
    const prev = undoStack.pop();
    applyHistoryMd(prev);
    return true;
  }

  function redo() {
    if (redoStack.length === 0) return false;
    const cur = serializeDocToMarkdown(docState);
    undoStack.push(cur);
    const next = redoStack.pop();
    applyHistoryMd(next);
    return true;
  }

  function notifyChanged() {
    const md = serializeDocToMarkdown(docState);
    if (!isApplyingHistory) {
      if (snapTimer) clearTimeout(snapTimer);
      snapTimer = setTimeout(() => {
        snapTimer = null;
        if (md !== lastSnapshotMd) {
          undoStack.push(lastSnapshotMd);
          if (undoStack.length > MAX_HISTORY) undoStack.shift();
          redoStack = [];
          lastSnapshotMd = md;
        }
      }, 320);
    }
    if (onChangeCallback) {
      onChangeCallback(md);
    }
  }

  // --- Render Full Notion-Style Canvas ---
  function renderPropertiesBar() {
    const host = document.getElementById('notion-props-bar');
    if (!host) return;
    const esc = window.ObsMarkdown.escHtml;
    const rows = docState.propOrder
      .filter((k) => k in docState.props)
      .map((k) => {
        const val = docState.props[k];
        if (k === 'tags' || k === 'tag' || Array.isArray(val)) {
          const arr = Array.isArray(val) ? val : String(val).split(',').map((s) => s.trim()).filter(Boolean);
          return `
            <div class="prop-row" data-prop-key="${esc(k)}">
              <div class="prop-key">${window.ObsIcons.svg(k === 'tags' ? 'hash' : 'list', 13)} <span>${esc(k)}</span></div>
              <div class="prop-val prop-chips">
                ${arr
                  .map(
                    (t, idx) =>
                      `<span class="prop-chip">${k === 'tags' ? '#' : ''}${esc(t)} <button type="button" class="chip-del" data-del-chip="${esc(k)}" data-chip-idx="${idx}">×</button></span>`
                  )
                  .join('')}
                <button type="button" class="prop-add-chip" data-add-chip="${esc(k)}">+ добавить</button>
              </div>
              <button type="button" class="prop-del-btn" data-del-prop="${esc(k)}" title="Удалить свойство">${window.ObsIcons.svg('x', 12)}</button>
            </div>`;
        }
        return `
          <div class="prop-row" data-prop-key="${esc(k)}">
            <div class="prop-key">${window.ObsIcons.svg('sliders', 13)} <span>${esc(k)}</span></div>
            <div class="prop-val">
              <input type="text" class="prop-input" data-edit-prop="${esc(k)}" value="${esc(String(val))}" />
            </div>
            <button type="button" class="prop-del-btn" data-del-prop="${esc(k)}" title="Удалить свойство">${window.ObsIcons.svg('x', 12)}</button>
          </div>`;
      })
      .join('');

    host.innerHTML = `
      <div class="props-list">${rows}</div>
      <div class="props-actions">
        <button type="button" class="btn-ghost small" id="btn-add-prop">${window.ObsIcons.svg('plus', 13)} Свойство</button>
        ${
          !docState.propOrder.includes('tags')
            ? `<button type="button" class="btn-ghost small" id="btn-add-tags-prop">${window.ObsIcons.svg('hash', 13)} Теги</button>`
            : ''
        }
      </div>
    `;
  }

  function renderBlocks() {
    if (!containerEl) return;
    renderPropertiesBar();
    const esc = window.ObsMarkdown.escHtml;
    let olNum = {};

    const html = docState.blocks
      .map((b, idx) => {
        if (b.type !== 'numbered') olNum = {};
        let numLabel = '';
        if (b.type === 'numbered') {
          const ind = b.indent || 0;
          olNum[ind] = (olNum[ind] || 0) + 1;
          numLabel = `${olNum[ind]}.`;
        }

        const isActive = activeBlockId === b.id;
        const indentPx = (b.indent || 0) * 24;
        const gutter = `
          <div class="blk-gutter">
            <button type="button" class="blk-btn-plus" data-blk-add="${b.id}" title="Добавить блок (/)">${window.ObsIcons.svg('plus', 14)}</button>
            <button type="button" class="blk-btn-drag" data-blk-menu="${b.id}" draggable="true" title="Перетащить или меню блока">${window.ObsIcons.svg('gripVertical', 14)}</button>
          </div>
        `;

        let bodyHtml = '';
        if (b.type === 'divider') {
          bodyHtml = `<div class="blk-divider"><hr/></div>`;
        } else if (b.type === 'image') {
          const offlineUrl = b.src ? window.ObsDB?.getOfflineMediaUrl?.(b.src) : null;
          const srcUrl = offlineUrl || (b.src?.startsWith('assets/') ? `/api/attachments/${b.src}` : b.src);
          if (/\.(webm|ogg|m4a|mp3|wav)$/i.test(b.src || '')) {
            bodyHtml = `
              <div class="blk-audio">
                <div class="blk-audio-hdr">${window.ObsIcons.svg('mic', 14)} <span>${esc(b.alt || 'Голосовая заметка')}</span></div>
                <audio controls preload="metadata" src="${esc(srcUrl)}"></audio>
                <input type="text" class="blk-img-caption" data-blk-alt="${b.id}" value="${esc(b.alt)}" placeholder="Подпись к аудиозаметке..." />
              </div>`;
          } else {
            bodyHtml = `
              <div class="blk-image">
                <img src="${esc(srcUrl)}" alt="${esc(b.alt)}" />
                <input type="text" class="blk-img-caption" data-blk-alt="${b.id}" value="${esc(b.alt)}" placeholder="Подпись к изображению..." />
              </div>`;
          }
        } else if (b.type === 'code') {
          const langLow = (b.lang || '').trim().toLowerCase();
          let richPreview = '';
          if (langLow === 'mermaid' && window.ObsRich?.renderMermaid) {
            richPreview = `<div class="blk-rich-preview">${window.ObsRich.renderMermaid(b.text || '')}</div>`;
          } else if ((langLow === 'math' || langLow === 'latex') && window.ObsRich?.renderMath) {
            richPreview = `<div class="blk-rich-preview">${window.ObsRich.renderMath(b.text || '', true)}</div>`;
          }
          const showCode = isActive || !richPreview;
          bodyHtml = `
            <div class="blk-code">
              <div class="blk-code-hdr">
                <input type="text" class="blk-lang-input" data-blk-lang="${b.id}" value="${esc(b.lang)}" placeholder="язык (rust, js, mermaid, math...)" />
                <button type="button" class="btn-ghost small" data-copy-code="${b.id}">${window.ObsIcons.svg('copy', 13)} Копировать</button>
              </div>
              ${richPreview ? `<div class="blk-rich-tap" data-blk-view="${b.id}" title="Нажмите, чтобы редактировать исходник">${richPreview}</div>` : ''}
              ${showCode ? `<textarea class="blk-code-ta" data-blk-ta="${b.id}" spellcheck="false" placeholder="Код...">${esc(b.text)}</textarea>` : ''}
            </div>`;
        } else if (b.type === 'callout') {
          const kind = b.kind || 'note';
          bodyHtml = `
            <div class="blk-callout callout ${esc(kind)}">
              <div class="blk-callout-hdr">
                <select class="blk-callout-kind" data-blk-kind="${b.id}">
                  <option value="note" ${kind === 'note' ? 'selected' : ''}>Note</option>
                  <option value="tip" ${kind === 'tip' ? 'selected' : ''}>Tip</option>
                  <option value="important" ${kind === 'important' ? 'selected' : ''}>Important</option>
                  <option value="warning" ${kind === 'warning' ? 'selected' : ''}>Warning</option>
                  <option value="caution" ${kind === 'caution' ? 'selected' : ''}>Caution</option>
                </select>
                <input type="text" class="blk-callout-title" data-blk-title="${b.id}" value="${esc(b.title)}" placeholder="Заголовок выноски..." />
              </div>
              <textarea class="blk-ta blk-callout-ta" data-blk-ta="${b.id}" placeholder="Текст выноски...">${esc(b.text)}</textarea>
            </div>`;
        } else if (b.type === 'toggle') {
          bodyHtml = `
            <div class="blk-toggle">
              <div class="blk-toggle-hdr">
                <button type="button" class="blk-toggle-arrow ${b.open ? 'open' : ''}" data-blk-toggle="${b.id}">${window.ObsIcons.svg('chevronRight', 15)}</button>
                <input type="text" class="blk-toggle-sum" data-blk-summary="${b.id}" value="${esc(b.summary)}" placeholder="Заголовок скрытого блока..." />
              </div>
              <div class="blk-toggle-body ${b.open ? '' : 'hidden'}">
                <textarea class="blk-ta" data-blk-ta="${b.id}" placeholder="Содержимое внутри блока...">${esc(b.text)}</textarea>
              </div>
            </div>`;
        } else if (b.type === 'columns') {
          bodyHtml = `
            <div class="blk-columns">
              <div class="blk-col-pane">
                <div class="blk-col-lbl">Колонка 1</div>
                <textarea class="blk-ta" data-blk-col-left="${b.id}" rows="2" placeholder="Левая колонка...">${esc(b.colLeft || '')}</textarea>
              </div>
              <div class="blk-col-pane">
                <div class="blk-col-lbl">Колонка 2</div>
                <textarea class="blk-ta" data-blk-col-right="${b.id}" rows="2" placeholder="Правая колонка...">${esc(b.colRight || '')}</textarea>
              </div>
            </div>`;
        } else if (b.type === 'table') {
          const rows = b.rows || [['Колонка 1', 'Колонка 2'], ['', '']];
          bodyHtml = `
            <div class="blk-table-wrap">
              <table class="blk-table">
                <thead>
                  <tr>
                    ${rows[0]
                      .map(
                        (cell, cIdx) =>
                          `<th><input type="text" data-tbl-cell="${b.id}:0:${cIdx}" value="${esc(cell)}" /></th>`
                      )
                      .join('')}
                  </tr>
                </thead>
                <tbody>
                  ${rows
                    .slice(1)
                    .map(
                      (row, rIdx) => `
                    <tr>
                      ${row
                        .map(
                          (cell, cIdx) =>
                            `<td><input type="text" data-tbl-cell="${b.id}:${rIdx + 1}:${cIdx}" value="${esc(cell)}" /></td>`
                        )
                        .join('')}
                    </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
              <div class="blk-table-actions">
                <button type="button" class="btn-ghost small" data-tbl-add-row="${b.id}">+ Строка</button>
                <button type="button" class="btn-ghost small" data-tbl-add-col="${b.id}">+ Колонка</button>
                <button type="button" class="btn-ghost small" data-tbl-del-row="${b.id}">− Строка</button>
              </div>
            </div>`;
        } else {
          // Text-based blocks: paragraph, h1, h2, h3, todo, bullet, numbered, quote
          let prefixEl = '';
          if (b.type === 'todo') {
            prefixEl = `<input type="checkbox" class="blk-todo-cb" data-blk-check="${b.id}" ${b.checked ? 'checked' : ''} />`;
          } else if (b.type === 'bullet') {
            prefixEl = `<span class="blk-bullet-dot">•</span>`;
          } else if (b.type === 'numbered') {
            prefixEl = `<span class="blk-num-lbl">${numLabel}</span>`;
          }

          const contentClass = `blk-content blk-type-${b.type} ${b.type === 'todo' && b.checked ? 'is-done' : ''}`;
          const placeholderText = idx === 0 && b.type === 'paragraph' ? "Начните писать или введите '/' для команд..." : "Введите '/' или '[['...";
          let inner = '';
          if (isActive && useLiveEditor(b.type)) {
            const initCaret = pendingCaretPos === 'end' ? (b.text || '').length : (pendingCaretPos ?? 0);
            const initKey = activeTokenKey(parseInlineTokens(b.text || ''), initCaret, initCaret);
            inner = `<div class="blk-live-ce ${contentClass}" contenteditable="true" spellcheck="true" data-blk-live="${b.id}" data-live-key="${initKey}" data-placeholder="${esc(placeholderText)}">${renderLiveBlockHtml(b.text || '', initCaret, initCaret)}</div>`;
          } else if (isActive) {
            inner = `<textarea class="blk-ta ${contentClass}" data-blk-ta="${b.id}" rows="1" placeholder="${esc(placeholderText)}">${esc(b.text)}</textarea>`;
          } else {
            inner = `<div class="blk-view ${contentClass}" data-blk-view="${b.id}">${renderInlineHtml(b.text)}</div>`;
          }

          bodyHtml = `<div class="blk-text-wrap" style="padding-left:${indentPx}px">${prefixEl}${inner}</div>`;
        }

        return `
          <div class="blk-row ${isActive ? 'is-active' : ''}" data-blk-id="${b.id}" draggable="false">
            ${gutter}
            <div class="blk-main">${bodyHtml}</div>
          </div>
        `;
      })
      .join('');

    containerEl.innerHTML = html;
    containerEl.querySelectorAll('textarea').forEach(autoGrow);
  }

  let pendingCaretPos = 'end';

  function focusBlock(blockId, caretPos = 'end') {
    activeBlockId = blockId;
    pendingCaretPos = caretPos;
    renderBlocks();
    const liveEl = containerEl?.querySelector(`[data-blk-live="${blockId}"]`);
    if (liveEl) {
      const b = docState.blocks.find((x) => x.id === blockId);
      const len = (b?.text || '').length;
      const pos = caretPos === 'end' ? len : Math.max(0, Math.min(caretPos, len));
      liveEl.focus({ preventScroll: false });
      setLiveSelection(liveEl, pos, pos);
      return;
    }
    const ta = containerEl?.querySelector(`textarea[data-blk-ta="${blockId}"]`);
    if (ta) {
      ta.focus({ preventScroll: false });
      const pos = caretPos === 'end' ? ta.value.length : Math.min(caretPos, ta.value.length);
      try { ta.setSelectionRange(pos, pos); } catch {}
      autoGrow(ta);
      if (window.innerWidth <= 860) {
        setTimeout(() => {
          try { ta.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch {}
        }, 60);
      }
    }
  }

  function isMobileViewport() {
    return window.innerWidth <= 860;
  }

  // --- Slash Menu & Inline [[ / # Autocomplete ---
  function openSlashMenu(blockId, anchorEl, query = '', slashStart = 0) {
    slashState = { open: true, blockId, query, slashStart, selectedIdx: 0 };
    renderSlashMenu(anchorEl);
  }

  function closeSlashMenu() {
    slashState.open = false;
    document.getElementById('slash-menu')?.classList.add('hidden');
  }

  function filteredSlashCommands() {
    const q = slashState.query.trim().toLowerCase();
    if (!q) return SLASH_COMMANDS;
    return SLASH_COMMANDS.filter(
      (c) => c.label.toLowerCase().includes(q) || c.kw.includes(q) || c.id.includes(q)
    );
  }

  function renderSlashMenu(anchorEl) {
    const menu = document.getElementById('slash-menu');
    if (!menu) return;
    const cmds = filteredSlashCommands();
    if (cmds.length === 0) {
      closeSlashMenu();
      return;
    }
    if (slashState.selectedIdx >= cmds.length) slashState.selectedIdx = 0;

    let lastGroup = '';
    menu.innerHTML = cmds
      .map((c, i) => {
        const hdr =
          !slashState.query.trim() && c.group !== lastGroup
            ? `<div class="slash-group-hdr">${c.group}</div>`
            : '';
        lastGroup = c.group;
        return `${hdr}
      <div class="slash-item ${i === slashState.selectedIdx ? 'selected' : ''}" data-slash-cmd="${c.id}">
        <span class="slash-ico">${window.ObsIcons.svg(c.icon, 16)}</span>
        <div class="slash-txt">
          <div class="slash-lbl">${c.label}</div>
          <div class="slash-desc">${c.desc}</div>
        </div>
      </div>`;
      })
      .join('');

    if (isMobileViewport()) {
      menu.style.top = '';
      menu.style.left = '';
      menu.classList.add('mobile-docked');
      menu.classList.remove('hidden');
      return;
    }
    menu.classList.remove('mobile-docked');

    if (anchorEl) {
      const rect = anchorEl.getBoundingClientRect();
      menu.classList.remove('hidden');
      const menuH = Math.min(280, menu.scrollHeight || 260);
      const spaceBelow = window.innerHeight - rect.bottom - 12;
      const top =
        spaceBelow >= Math.min(180, menuH)
          ? rect.bottom + 6
          : Math.max(12, rect.top - menuH - 6);
      const left = Math.min(window.innerWidth - 260, Math.max(12, rect.left));
      menu.style.top = `${Math.max(12, top)}px`;
      menu.style.left = `${left}px`;
      return;
    }
    menu.classList.remove('hidden');
  }

  function applySlashCommand(cmdId) {
    const idx = docState.blocks.findIndex((b) => b.id === slashState.blockId);
    if (idx === -1) return;
    const b = docState.blocks[idx];

    // Remove `/query` from text if triggered by typing `/`
    if (b.text && slashState.slashStart >= 0) {
      const before = b.text.slice(0, slashState.slashStart);
      const after = b.text.slice(slashState.slashStart + 1 + slashState.query.length);
      b.text = (before + after).trimStart();
    }

    closeSlashMenu();

    if (cmdId === 'today') {
      const today = new Date().toISOString().slice(0, 10);
      b.text = b.text ? `${b.text} ${today}` : today;
      notifyChanged();
      focusBlock(b.id, 'end');
      return;
    }

    if (cmdId === 'wikilink' || cmdId === 'transclude') {
      b.text = `${b.text}${cmdId === 'transclude' ? '![[' : '[['}`;
      notifyChanged();
      focusBlock(b.id, 'end');
      const ta = containerEl?.querySelector(`textarea[data-blk-ta="${b.id}"]`);
      if (ta) checkBlockAutocomplete(b.id, ta);
      return;
    }

    if (cmdId === 'diagram' || cmdId === 'math') {
      b.type = 'code';
      if (cmdId === 'diagram') {
        b.lang = 'mermaid';
        b.text = 'flowchart LR\n  A[Идея] --> B[План]\n  B --> C[Готово]';
      } else {
        b.lang = 'math';
        b.text = 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}';
      }
      notifyChanged();
      focusBlock(b.id, 'end');
      return;
    }

    if (cmdId === 'divider') {
      b.type = 'divider';
      b.text = '';
      const next = makeBlock('paragraph', { text: '' });
      docState.blocks.splice(idx + 1, 0, next);
      notifyChanged();
      focusBlock(next.id, 0);
      return;
    }

    b.type = cmdId;
    if (cmdId === 'table' && (!b.rows || b.rows.length === 0)) {
      b.rows = [
        ['Колонка 1', 'Колонка 2'],
        ['', '']
      ];
    }
    notifyChanged();
    renderBlocks();

    if (cmdId === 'table') {
      const firstCell = containerEl?.querySelector(`input[data-tbl-cell="${b.id}:0:0"]`);
      firstCell?.focus();
    } else if (cmdId === 'toggle') {
      const sumInp = containerEl?.querySelector(`input[data-blk-summary="${b.id}"]`);
      sumInp?.focus();
    } else {
      focusBlock(b.id, 'end');
    }
  }

  function checkBlockAutocomplete(blockId, el, rawText = null, caretPos = null) {
    const popup = document.getElementById('block-ac-popup');
    if (!popup || !el) return;
    const val = rawText !== null ? rawText : el.value || '';
    const pos = caretPos !== null ? caretPos : el.selectionStart || 0;
    const before = val.slice(0, pos);

    const linkMatch = before.match(/\[\[([^\[\]\n]*)$/);
    if (linkMatch) {
      const q = linkMatch[1].toLowerCase();
      const notes = window.ObsApp?.getNotesMetaList() || [];
      acState = {
        open: true,
        blockId,
        type: 'link',
        startIdx: pos - linkMatch[1].length,
        selectedIdx: 0,
        items: notes
          .filter((n) => n.title.toLowerCase().includes(q) || n.path.toLowerCase().includes(q))
          .slice(0, 8)
          .map((n) => ({ label: n.title, sub: n.folder || '/', insert: `${n.title}]]` }))
      };
      renderBlockAcPopup(popup, el);
      return;
    }

    const tagMatch = before.match(/(?:^|\s)#([A-Za-zА-Яа-яЁё0-9_/\-]*)$/);
    if (tagMatch) {
      const q = tagMatch[1].toLowerCase();
      const tags = window.ObsApp?.getAllTags() || [];
      acState = {
        open: true,
        blockId,
        type: 'tag',
        startIdx: pos - tagMatch[1].length,
        selectedIdx: 0,
        items: tags
          .filter((t) => t.tag.toLowerCase().includes(q))
          .slice(0, 8)
          .map((t) => ({ label: `#${t.tag}`, sub: `${t.count}`, insert: `${t.tag} ` }))
      };
      renderBlockAcPopup(popup, el);
      return;
    }

    closeBlockAc();
  }

  function renderBlockAcPopup(popup, ta) {
    if (acState.items.length === 0) {
      closeBlockAc();
      return;
    }
    const anchor = ta || containerEl?.querySelector(`[data-blk-live="${acState.blockId}"], textarea[data-blk-ta="${acState.blockId}"]`);
    const rect = anchor ? anchor.getBoundingClientRect() : { bottom: 120, left: 40 };
    if (isMobileViewport()) {
      popup.style.top = '';
      popup.style.left = '';
      popup.classList.add('mobile-docked');
    } else {
      popup.classList.remove('mobile-docked');
      popup.style.top = `${Math.min(window.innerHeight - 210, rect.bottom + 4)}px`;
      popup.style.left = `${Math.min(window.innerWidth - 270, Math.max(12, rect.left))}px`;
    }
    const esc = window.ObsMarkdown?.escHtml || ((s) => String(s));
    popup.innerHTML = acState.items
      .map(
        (it, i) =>
          `<div class="ac-item ${i === acState.selectedIdx ? 'selected' : ''}" data-bac-idx="${i}"><span>${esc(it.label)}</span><span class="muted">${esc(it.sub)}</span></div>`
      )
      .join('');
    popup.classList.remove('hidden');
  }

  function closeBlockAc() {
    acState.open = false;
    document.getElementById('block-ac-popup')?.classList.add('hidden');
  }

  function applyBlockAc(idx) {
    const item = acState.items[idx];
    const b = docState.blocks.find((x) => x.id === acState.blockId);
    if (!item || !b) return;
    const liveEl = containerEl?.querySelector(`[data-blk-live="${acState.blockId}"]`);
    if (liveEl) {
      const sel = getLiveSelection(liveEl);
      const raw = readLiveText(liveEl);
      const start = Math.min(acState.startIdx, raw.length);
      const end = Math.max(start, sel.start);
      const nextText = raw.slice(0, start) + item.insert + raw.slice(end);
      const nextCaret = start + item.insert.length;
      b.text = nextText;
      closeBlockAc();
      liveEl.innerHTML = renderLiveBlockHtml(nextText, nextCaret, nextCaret);
      liveEl.dataset.liveKey = activeTokenKey(parseInlineTokens(nextText), nextCaret, nextCaret);
      setLiveSelection(liveEl, nextCaret, nextCaret);
      notifyChanged();
      liveEl.focus();
      return;
    }
    const ta = containerEl?.querySelector(`textarea[data-blk-ta="${acState.blockId}"]`);
    if (!ta) return;
    ta.setRangeText(item.insert, acState.startIdx, ta.selectionStart, 'end');
    b.text = ta.value;
    closeBlockAc();
    autoGrow(ta);
    notifyChanged();
    ta.focus();
  }

  // --- Floating Selection Bubble Toolbar ---
  function updateSelectionBubble(ta) {
    const bubble = document.getElementById('selection-bubble');
    if (!bubble || !ta || isMobileViewport()) {
      bubble?.classList.add('hidden');
      return;
    }
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    if (end <= start) {
      bubble.classList.add('hidden');
      return;
    }
    const rect = ta.getBoundingClientRect();
    bubble.style.top = `${Math.max(8, rect.top - 42)}px`;
    bubble.style.left = `${Math.min(window.innerWidth - 260, Math.max(12, rect.left + 16))}px`;
    bubble.classList.remove('hidden');
  }

  function applyBubbleWrap(wrapKind) {
    const ta =
      containerEl?.querySelector(`textarea[data-blk-ta="${activeBlockId}"]`) ||
      document.getElementById('note-editor');
    if (!ta) return;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const sel = ta.value.slice(start, end);
    if (!sel) return;

    let replacement = sel;
    if (wrapKind === 'bold') replacement = `**${sel}**`;
    else if (wrapKind === 'italic') replacement = `*${sel}*`;
    else if (wrapKind === 'strike') replacement = `~~${sel}~~`;
    else if (wrapKind === 'code') replacement = `\`${sel}\``;
    else if (wrapKind === 'wikilink') replacement = `[[${sel}]]`;
    else if (wrapKind === 'url') {
      const url = prompt('Вставьте ссылку (https://...):', 'https://');
      if (!url) return;
      replacement = `[${sel}](${url})`;
    }

    ta.setRangeText(replacement, start, end, 'select');
    const b = docState.blocks.find((x) => x.id === activeBlockId);
    if (b && ta.dataset.blkTa) {
      b.text = ta.value;
      autoGrow(ta);
      notifyChanged();
    } else if (ta.id === 'note-editor') {
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
    document.getElementById('selection-bubble')?.classList.add('hidden');
  }

  // --- Block Context Menu (Turn into / Move / Duplicate / Delete) ---
  function openBlockContextMenu(blockId, anchorEl) {
    blockMenuId = blockId;
    const menu = document.getElementById('block-context-menu');
    if (!menu) return;
    const rect = anchorEl.getBoundingClientRect();
    menu.style.top = `${Math.min(window.innerHeight - 250, rect.bottom + 4)}px`;
    menu.style.left = `${Math.min(window.innerWidth - 220, Math.max(12, rect.left))}px`;
    menu.classList.remove('hidden');
  }

  function closeBlockContextMenu() {
    blockMenuId = null;
    document.getElementById('block-context-menu')?.classList.add('hidden');
  }

  function tryInputRule(block, ta) {
    if (block.type !== 'paragraph') return false;
    const val = ta.value;
    const rules = [
      { re: /^### $/, type: 'h3' },
      { re: /^## $/, type: 'h2' },
      { re: /^# $/, type: 'h1' },
      { re: /^(?:- )?\[ \] $/, type: 'todo', checked: false },
      { re: /^(?:- )?\[[xX]\] $/, type: 'todo', checked: true },
      { re: /^[-*] $/, type: 'bullet' },
      { re: /^1\. $/, type: 'numbered' },
      { re: /^> $/, type: 'quote' }
    ];
    for (const r of rules) {
      if (r.re.test(val)) {
        block.type = r.type;
        if (r.checked !== undefined) block.checked = r.checked;
        block.text = '';
        notifyChanged();
        focusBlock(block.id, 0);
        return true;
      }
    }
    if (val === '---') {
      const idx = docState.blocks.findIndex((x) => x.id === block.id);
      block.type = 'divider';
      block.text = '';
      const next = makeBlock('paragraph', { text: '' });
      docState.blocks.splice(idx + 1, 0, next);
      notifyChanged();
      focusBlock(next.id, 0);
      return true;
    }
    if (val === '```') {
      block.type = 'code';
      block.lang = '';
      block.text = '';
      notifyChanged();
      focusBlock(block.id, 0);
      return true;
    }
    return false;
  }

  function loadMarkdown(md, cb) {
    onChangeCallback = cb;
    docState = parseMarkdownToDoc(md);
    if (snapTimer) {
      clearTimeout(snapTimer);
      snapTimer = null;
    }
    undoStack = [];
    redoStack = [];
    lastSnapshotMd = serializeDocToMarkdown(docState);
    activeBlockId = null;
    closeSlashMenu();
    closeBlockAc();
    renderBlocks();
  }

  function getMarkdown() {
    return serializeDocToMarkdown(docState);
  }

  function bindEvents() {
    containerEl = document.getElementById('notion-blocks-list');
    if (!containerEl) return;

    document.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const notesView = document.getElementById('view-notes');
      const notionPane = document.getElementById('pane-notion');
      if (!notesView?.classList.contains('active') || notionPane?.classList.contains('hidden')) return;
      const active = document.activeElement;
      if (active && (active.tagName === 'INPUT' || active.tagName === 'SELECT' || active.tagName === 'TEXTAREA') && !containerEl.contains(active)) return;
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        if (undo()) e.preventDefault();
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        if (redo()) e.preventDefault();
      }
    });

    // Click unfocused block -> focus for live editing (unless clicking wikilink/tag/checkbox)
    containerEl.addEventListener('click', (e) => {
      const wl = e.target.closest('a[data-wikilink]');
      if (wl) {
        e.preventDefault();
        e.stopPropagation();
        window.ObsApp?.createOrOpenWikilink(wl.dataset.wikilink);
        return;
      }
      const tg = e.target.closest('a[data-tag]');
      if (tg) {
        e.preventDefault();
        e.stopPropagation();
        window.ObsApp?.searchByTag(tg.dataset.tag);
        return;
      }

      const viewEl = e.target.closest('[data-blk-view]');
      if (viewEl) {
        const bid = viewEl.dataset.blkView;
        let caret = 'end';
        const b = docState.blocks.find((x) => x.id === bid);
        if (b && useLiveEditor(b.type) && b.text) {
          // Estimate raw offset in clicked view element (so clicking a bold word reveals ONLY that word!)
          const sel = window.getSelection?.();
          if (sel && sel.rangeCount > 0 && viewEl.contains(sel.anchorNode)) {
            const r = document.createRange();
            r.selectNodeContents(viewEl);
            r.setEnd(sel.anchorNode, sel.anchorOffset);
            const visBefore = r.toString();
            // Approximate match against raw text tokens by stripping markdown markers from visible prefix
            const clickedTok = e.target.closest('.lp-tok');
            const cleanVis = visBefore.replace(/\*\*/g, '').replace(/\*/g, '').replace(/~~/g, '').replace(/`/g, '').replace(/\[\[|\]\]/g, '').trimEnd();
            const tokens = parseInlineTokens(b.text);
            let rawGuess = cleanVis.length;
            let visAcc = 0;
            let rawAcc = 0;
            let matched = false;
            for (const t of tokens) {
              const plainGap = b.text.slice(rawAcc, t.start);
              if (rawGuess <= visAcc + plainGap.length) {
                rawGuess = rawAcc + (rawGuess - visAcc);
                matched = true;
                break;
              }
              visAcc += plainGap.length;
              rawAcc = t.start;
              if (rawGuess <= visAcc + t.inner.length) {
                rawGuess = t.start + t.pre.length + (rawGuess - visAcc);
                matched = true;
                break;
              }
              visAcc += t.inner.length;
              rawAcc = t.end;
            }
            if (!matched) rawGuess = rawAcc + Math.max(0, rawGuess - visAcc);
            caret = clickedTok ? Math.max(0, Math.min(b.text.length, rawGuess)) : Math.max(0, Math.min(b.text.length, rawGuess));
          }
        }
        focusBlock(bid, caret);
        return;
      }

      const plusBtn = e.target.closest('[data-blk-add]');
      if (plusBtn) {
        const idx = docState.blocks.findIndex((b) => b.id === plusBtn.dataset.blkAdd);
        if (idx !== -1) {
          const nb = makeBlock('paragraph', { text: '' });
          docState.blocks.splice(idx + 1, 0, nb);
          notifyChanged();
          focusBlock(nb.id, 0);
          const ta = containerEl.querySelector(`textarea[data-blk-ta="${nb.id}"]`);
          openSlashMenu(nb.id, ta || plusBtn, '', -1);
        }
        return;
      }

      const menuBtn = e.target.closest('[data-blk-menu]');
      if (menuBtn) {
        openBlockContextMenu(menuBtn.dataset.blkMenu, menuBtn);
        return;
      }

      const toggleBtn = e.target.closest('[data-blk-toggle]');
      if (toggleBtn) {
        const b = docState.blocks.find((x) => x.id === toggleBtn.dataset.blkToggle);
        if (b) {
          b.open = !b.open;
          notifyChanged();
          renderBlocks();
        }
        return;
      }

      const copyBtn = e.target.closest('[data-copy-code]');
      if (copyBtn) {
        const b = docState.blocks.find((x) => x.id === copyBtn.dataset.copyCode);
        if (b) {
          navigator.clipboard?.writeText(b.text || '');
          window.ObsApp?.showToast('Код скопирован');
        }
        return;
      }

      const addRow = e.target.closest('[data-tbl-add-row]');
      if (addRow) {
        const b = docState.blocks.find((x) => x.id === addRow.dataset.tblAddRow);
        if (b) {
          const cols = b.rows[0]?.length || 2;
          b.rows.push(Array(cols).fill(''));
          notifyChanged();
          renderBlocks();
        }
        return;
      }

      const addCol = e.target.closest('[data-tbl-add-col]');
      if (addCol) {
        const b = docState.blocks.find((x) => x.id === addCol.dataset.tblAddCol);
        if (b) {
          b.rows.forEach((r, idx) => r.push(idx === 0 ? `Колонка ${r.length + 1}` : ''));
          notifyChanged();
          renderBlocks();
        }
        return;
      }

      const delRow = e.target.closest('[data-tbl-del-row]');
      if (delRow) {
        const b = docState.blocks.find((x) => x.id === delRow.dataset.tblDelRow);
        if (b && b.rows.length > 2) {
          b.rows.pop();
          notifyChanged();
          renderBlocks();
        }
      }
    });

    // Checkbox & Input events inside blocks
    containerEl.addEventListener('change', (e) => {
      const cb = e.target.closest('[data-blk-check]');
      if (cb) {
        const b = docState.blocks.find((x) => x.id === cb.dataset.blkCheck);
        if (b) {
          b.checked = cb.checked;
          notifyChanged();
          renderBlocks();
        }
        return;
      }
      const kindSel = e.target.closest('[data-blk-kind]');
      if (kindSel) {
        const b = docState.blocks.find((x) => x.id === kindSel.dataset.blkKind);
        if (b) {
          b.kind = kindSel.value;
          notifyChanged();
          renderBlocks();
        }
      }
    });

    containerEl.addEventListener('input', (e) => {
      const liveEl = e.target.closest('[data-blk-live]');
      if (liveEl) {
        const id = liveEl.dataset.blkLive;
        const b = docState.blocks.find((x) => x.id === id);
        if (!b) return;
        const raw = readLiveText(liveEl);
        b.text = raw;
        if (b.type === 'paragraph' && tryInputRule(b, { value: raw })) return;
        const sel = getLiveSelection(liveEl);
        syncLiveTokens(liveEl, b, false);
        const before = raw.slice(0, sel.start);
        const slashM = before.match(/(?:^|\s)\/([^\s/]*)$/);
        if (slashM && b.type !== 'code') {
          openSlashMenu(id, liveEl, slashM[1], before.lastIndexOf('/'));
        } else if (slashState.open) {
          closeSlashMenu();
        }
        checkBlockAutocomplete(id, liveEl, raw, sel.start);
        notifyChanged();
        return;
      }

      const ta = e.target.closest('textarea[data-blk-ta]');
      if (ta) {
        const id = ta.dataset.blkTa;
        const b = docState.blocks.find((x) => x.id === id);
        if (!b) return;
        b.text = ta.value;
        autoGrow(ta);

        if (tryInputRule(b, ta)) return;

        // Slash command detection
        const pos = ta.selectionStart;
        const before = ta.value.slice(0, pos);
        const slashM = before.match(/(?:^|\s)\/([^\s/]*)$/);
        if (slashM && b.type !== 'code') {
          const slashPos = before.lastIndexOf('/');
          openSlashMenu(id, ta, slashM[1], slashPos);
        } else if (slashState.open) {
          closeSlashMenu();
        }

        checkBlockAutocomplete(id, ta);
        notifyChanged();
        return;
      }

      const tblInp = e.target.closest('[data-tbl-cell]');
      if (tblInp) {
        const [id, rStr, cStr] = tblInp.dataset.tblCell.split(':');
        const b = docState.blocks.find((x) => x.id === id);
        if (b) {
          b.rows[Number(rStr)][Number(cStr)] = tblInp.value;
          notifyChanged();
        }
        return;
      }

      const sumInp = e.target.closest('[data-blk-summary]');
      if (sumInp) {
        const b = docState.blocks.find((x) => x.id === sumInp.dataset.blkSummary);
        if (b) {
          b.summary = sumInp.value;
          notifyChanged();
        }
        return;
      }

      const langInp = e.target.closest('[data-blk-lang]');
      if (langInp) {
        const b = docState.blocks.find((x) => x.id === langInp.dataset.blkLang);
        if (b) {
          b.lang = langInp.value;
          notifyChanged();
        }
        return;
      }

      const titleInp = e.target.closest('[data-blk-title]');
      if (titleInp) {
        const b = docState.blocks.find((x) => x.id === titleInp.dataset.blkTitle);
        if (b) {
          b.title = titleInp.value;
          notifyChanged();
        }
        return;
      }

      const altInp = e.target.closest('[data-blk-alt]');
      if (altInp) {
        const b = docState.blocks.find((x) => x.id === altInp.dataset.blkAlt);
        if (b) {
          b.alt = altInp.value;
          notifyChanged();
        }
        return;
      }

      const colL = e.target.closest('[data-blk-col-left]');
      if (colL) {
        const b = docState.blocks.find((x) => x.id === colL.dataset.blkColLeft);
        if (b) {
          b.colLeft = colL.value;
          autoGrow(colL);
          notifyChanged();
        }
        return;
      }

      const colR = e.target.closest('[data-blk-col-right]');
      if (colR) {
        const b = docState.blocks.find((x) => x.id === colR.dataset.blkColRight);
        if (b) {
          b.colRight = colR.value;
          autoGrow(colR);
          notifyChanged();
        }
      }
    });

    containerEl.addEventListener('keydown', (e) => {
      const liveEl = e.target.closest('[data-blk-live]');
      if (liveEl) {
        const id = liveEl.dataset.blkLive;
        const idx = docState.blocks.findIndex((x) => x.id === id);
        const b = docState.blocks[idx];
        if (!b) return;
        const sel = getLiveSelection(liveEl);
        if (acState.open) {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            acState.selectedIdx = (acState.selectedIdx + 1) % acState.items.length;
            renderBlockAcPopup(document.getElementById('block-ac-popup'), liveEl);
            return;
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            acState.selectedIdx = (acState.selectedIdx - 1 + acState.items.length) % acState.items.length;
            renderBlockAcPopup(document.getElementById('block-ac-popup'), liveEl);
            return;
          }
          if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            applyBlockAc(acState.selectedIdx);
            return;
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            closeBlockAc();
            return;
          }
        }
        if (slashState.open) {
          const cmds = filteredSlashCommands();
          if (e.key === 'ArrowDown') { e.preventDefault(); slashState.selectedIdx = (slashState.selectedIdx + 1) % cmds.length; renderSlashMenu(null); return; }
          if (e.key === 'ArrowUp') { e.preventDefault(); slashState.selectedIdx = (slashState.selectedIdx - 1 + cmds.length) % cmds.length; renderSlashMenu(null); return; }
          if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); if (cmds[slashState.selectedIdx]) applySlashCommand(cmds[slashState.selectedIdx].id); return; }
          if (e.key === 'Escape') { e.preventDefault(); closeSlashMenu(); return; }
        }
        if (e.key === 'Tab' && ['todo', 'bullet', 'numbered'].includes(b.type)) {
          e.preventDefault();
          b.indent = Math.max(0, Math.min(4, (b.indent || 0) + (e.shiftKey ? -1 : 1)));
          notifyChanged();
          focusBlock(b.id, sel.start);
          return;
        }
        if (e.key === 'Enter' && !e.shiftKey && ['paragraph', 'h1', 'h2', 'h3', 'todo', 'bullet', 'numbered'].includes(b.type)) {
          e.preventDefault();
          if (!b.text.trim() && ['todo', 'bullet', 'numbered'].includes(b.type)) {
            b.type = 'paragraph'; b.indent = 0; notifyChanged(); focusBlock(b.id, 0); return;
          }
          const before = b.text.slice(0, sel.start);
          const after = b.text.slice(sel.end);
          b.text = before;
          const nextType = ['todo', 'bullet', 'numbered'].includes(b.type) ? b.type : 'paragraph';
          const nextBlock = makeBlock(nextType, { text: after, indent: b.indent || 0 });
          docState.blocks.splice(idx + 1, 0, nextBlock);
          notifyChanged();
          focusBlock(nextBlock.id, 0);
          return;
        }
        if (e.key === 'Backspace' && sel.start === 0 && sel.end === 0) {
          if (b.indent > 0) { e.preventDefault(); b.indent--; notifyChanged(); focusBlock(b.id, 0); return; }
          if (['h1', 'h2', 'h3', 'todo', 'bullet', 'numbered', 'quote'].includes(b.type)) { e.preventDefault(); b.type = 'paragraph'; notifyChanged(); focusBlock(b.id, 0); return; }
          if (b.type === 'paragraph' && idx > 0) {
            const prev = docState.blocks[idx - 1];
            if (LIVE_TEXT_TYPES.includes(prev.type)) {
              e.preventDefault();
              const joinPos = prev.text.length;
              prev.text += b.text;
              docState.blocks.splice(idx, 1);
              notifyChanged();
              focusBlock(prev.id, joinPos);
              return;
            }
          }
        }
        if (e.key === 'ArrowUp' && sel.start === 0 && idx > 0) { e.preventDefault(); focusBlock(docState.blocks[idx - 1].id, 'end'); return; }
        if (e.key === 'ArrowDown' && sel.end === (b.text || '').length && idx < docState.blocks.length - 1) { e.preventDefault(); focusBlock(docState.blocks[idx + 1].id, 0); return; }
        if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'b' || e.key.toLowerCase() === 'i')) {
          e.preventDefault();
          const wrapStr = e.key.toLowerCase() === 'b' ? '**' : '*';
          const mockTa = {
            value: b.text || '',
            selectionStart: sel.start,
            selectionEnd: sel.end,
            setRangeText(rep, rs, re, mode) {
              this.value = this.value.slice(0, rs) + rep + this.value.slice(re);
              if (mode === 'select') { this.selectionStart = rs; this.selectionEnd = rs + rep.length; }
              else { this.selectionStart = rs + rep.length; this.selectionEnd = this.selectionStart; }
            },
            setSelectionRange(ns, ne) { this.selectionStart = ns; this.selectionEnd = ne; }
          };
          applyToggleWrapOnTextarea(mockTa, wrapStr);
          b.text = mockTa.value;
          liveEl.innerHTML = renderLiveBlockHtml(b.text, mockTa.selectionStart, mockTa.selectionEnd);
          liveEl.dataset.liveKey = activeTokenKey(parseInlineTokens(b.text), mockTa.selectionStart, mockTa.selectionEnd);
          setLiveSelection(liveEl, mockTa.selectionStart, mockTa.selectionEnd);
          notifyChanged();
        }
        return;
      }

      const ta = e.target.closest('textarea[data-blk-ta]');
      if (!ta) return;
      const id = ta.dataset.blkTa;
      const idx = docState.blocks.findIndex((x) => x.id === id);
      const b = docState.blocks[idx];
      if (!b) return;

      // Handle open Slash Menu keys
      if (slashState.open) {
        const cmds = filteredSlashCommands();
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          slashState.selectedIdx = (slashState.selectedIdx + 1) % cmds.length;
          renderSlashMenu(null);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          slashState.selectedIdx = (slashState.selectedIdx - 1 + cmds.length) % cmds.length;
          renderSlashMenu(null);
          return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          if (cmds[slashState.selectedIdx]) applySlashCommand(cmds[slashState.selectedIdx].id);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          closeSlashMenu();
          return;
        }
      }

      // Handle open [[ / # Autocomplete keys
      if (acState.open) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          acState.selectedIdx = (acState.selectedIdx + 1) % acState.items.length;
          renderBlockAcPopup(document.getElementById('block-ac-popup'), ta);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          acState.selectedIdx = (acState.selectedIdx - 1 + acState.items.length) % acState.items.length;
          renderBlockAcPopup(document.getElementById('block-ac-popup'), ta);
          return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          applyBlockAc(acState.selectedIdx);
          return;
        }
        if (e.key === 'Escape') {
          closeBlockAc();
          return;
        }
      }

      // List Indentation (Tab / Shift+Tab)
      if (e.key === 'Tab' && ['todo', 'bullet', 'numbered'].includes(b.type)) {
        e.preventDefault();
        b.indent = Math.max(0, Math.min(4, (b.indent || 0) + (e.shiftKey ? -1 : 1)));
        notifyChanged();
        focusBlock(b.id, ta.selectionStart);
        return;
      }

      // Enter inside single-line-feeling blocks (h1/h2/h3/todo/bullet/numbered/paragraph)
      if (
        e.key === 'Enter' &&
        !e.shiftKey &&
        ['paragraph', 'h1', 'h2', 'h3', 'todo', 'bullet', 'numbered'].includes(b.type)
      ) {
        e.preventDefault();
        if (!b.text.trim() && ['todo', 'bullet', 'numbered'].includes(b.type)) {
          b.type = 'paragraph';
          b.indent = 0;
          notifyChanged();
          focusBlock(b.id, 0);
          return;
        }
        const pos = ta.selectionStart;
        const before = b.text.slice(0, pos);
        const after = b.text.slice(ta.selectionEnd);
        b.text = before;

        const nextType = ['todo', 'bullet', 'numbered'].includes(b.type) ? b.type : 'paragraph';
        const nextBlock = makeBlock(nextType, { text: after, indent: b.indent || 0 });
        docState.blocks.splice(idx + 1, 0, nextBlock);
        notifyChanged();
        focusBlock(nextBlock.id, 0);
        return;
      }

      // Backspace at start of block
      if (e.key === 'Backspace' && ta.selectionStart === 0 && ta.selectionEnd === 0) {
        if (b.indent > 0) {
          e.preventDefault();
          b.indent--;
          notifyChanged();
          focusBlock(b.id, 0);
          return;
        }
        if (['h1', 'h2', 'h3', 'todo', 'bullet', 'numbered', 'quote'].includes(b.type)) {
          e.preventDefault();
          b.type = 'paragraph';
          notifyChanged();
          focusBlock(b.id, 0);
          return;
        }
        if (b.type === 'paragraph' && idx > 0) {
          const prev = docState.blocks[idx - 1];
          if (['paragraph', 'h1', 'h2', 'h3', 'todo', 'bullet', 'numbered', 'quote'].includes(prev.type)) {
            e.preventDefault();
            const joinPos = prev.text.length;
            prev.text += b.text;
            docState.blocks.splice(idx, 1);
            notifyChanged();
            focusBlock(prev.id, joinPos);
            return;
          }
        }
      }

      // Cross-block Arrow navigation
      if (e.key === 'ArrowUp' && ta.selectionStart === 0 && idx > 0) {
        e.preventDefault();
        focusBlock(docState.blocks[idx - 1].id, 'end');
        return;
      }
      if (e.key === 'ArrowDown' && ta.selectionStart === ta.value.length && idx < docState.blocks.length - 1) {
        e.preventDefault();
        focusBlock(docState.blocks[idx + 1].id, 0);
        return;
      }

      // Inline formatting shortcuts Ctrl+B / Ctrl+I
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        applyToggleWrapOnTextarea(ta, '**');
        b.text = ta.value;
        autoGrow(ta);
        notifyChanged();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        applyToggleWrapOnTextarea(ta, '*');
        b.text = ta.value;
        autoGrow(ta);
        notifyChanged();
      }
    });

    // Blur unfocused block back to rich rendered HTML
    containerEl.addEventListener('focusout', (e) => {
      const ta = e.target.closest('textarea[data-blk-ta], [data-blk-live]');
      if (!ta) return;
      const bid = ta.dataset.blkTa || ta.dataset.blkLive;
      setTimeout(() => {
        if (slashState.open || acState.open || blockMenuId) return;
        const curFocus = document.activeElement;
        if (
          curFocus &&
          (curFocus.closest('#slash-menu') ||
            curFocus.closest('#block-ac-popup') ||
            curFocus.closest('#selection-bubble') ||
            curFocus.closest('#mobile-kb-bar') ||
            curFocus.closest('#mobile-kb-submenu'))
        ) {
          return;
        }
        if (!containerEl.contains(curFocus) || curFocus !== ta) {
          document.getElementById('selection-bubble')?.classList.add('hidden');
          const curIsBlk = Boolean(curFocus && (curFocus.dataset?.blkTa || curFocus.dataset?.blkLive));
          if (activeBlockId === bid && !curIsBlk) {
            activeBlockId = null;
            renderBlocks();
          }
        }
      }, 140);
    });

    containerEl.addEventListener('keyup', (e) => {
      const liveEl = e.target.closest('[data-blk-live]');
      if (liveEl) {
        const b = docState.blocks.find((x) => x.id === liveEl.dataset.blkLive);
        if (b) syncLiveTokens(liveEl, b, false);
        return;
      }
      const ta = e.target.closest('textarea[data-blk-ta]');
      if (ta) updateSelectionBubble(ta);
    });
    containerEl.addEventListener('mouseup', (e) => {
      const liveEl = e.target.closest('[data-blk-live]');
      if (liveEl) {
        setTimeout(() => {
          const b = docState.blocks.find((x) => x.id === liveEl.dataset.blkLive);
          if (b) syncLiveTokens(liveEl, b, false);
        }, 0);
        return;
      }
      const ta = e.target.closest('textarea[data-blk-ta]');
      if (ta) setTimeout(() => updateSelectionBubble(ta), 10);
    });

    // Drag & drop reorder
    containerEl.addEventListener('dragstart', (e) => {
      const handle = e.target.closest('.blk-btn-drag[data-blk-menu]');
      if (!handle) return;
      dragSrcId = handle.dataset.blkMenu;
      e.dataTransfer.effectAllowed = 'move';
      handle.closest('.blk-row')?.classList.add('dragging');
    });
    containerEl.addEventListener('dragover', (e) => {
      if (!dragSrcId) return;
      e.preventDefault();
      const row = e.target.closest('.blk-row[data-blk-id]');
      containerEl.querySelectorAll('.blk-row.drag-over').forEach((r) => r.classList.remove('drag-over'));
      if (row && row.dataset.blkId !== dragSrcId) row.classList.add('drag-over');
    });
    containerEl.addEventListener('drop', (e) => {
      if (!dragSrcId) return;
      e.preventDefault();
      const targetRow = e.target.closest('.blk-row[data-blk-id]');
      if (targetRow && targetRow.dataset.blkId !== dragSrcId) {
        const fromIdx = docState.blocks.findIndex((b) => b.id === dragSrcId);
        const toIdx = docState.blocks.findIndex((b) => b.id === targetRow.dataset.blkId);
        if (fromIdx !== -1 && toIdx !== -1) {
          const [moved] = docState.blocks.splice(fromIdx, 1);
          docState.blocks.splice(toIdx, 0, moved);
          notifyChanged();
          renderBlocks();
        }
      }
      dragSrcId = null;
    });
    containerEl.addEventListener('dragend', () => {
      dragSrcId = null;
      containerEl.querySelectorAll('.blk-row').forEach((r) => r.classList.remove('dragging', 'drag-over'));
    });

    // Notion Properties bar events
    document.getElementById('notion-props-bar')?.addEventListener('click', (e) => {
      if (e.target.closest('#btn-add-prop')) {
        const key = prompt('Название свойства (например: status, date, project):');
        if (!key || !key.trim()) return;
        const k = key.trim();
        if (!docState.propOrder.includes(k)) docState.propOrder.push(k);
        docState.props[k] = k === 'date' ? new Date().toISOString().slice(0, 10) : '';
        notifyChanged();
        renderPropertiesBar();
        return;
      }
      if (e.target.closest('#btn-add-tags-prop')) {
        if (!docState.propOrder.includes('tags')) docState.propOrder.unshift('tags');
        if (!Array.isArray(docState.props.tags)) docState.props.tags = [];
        notifyChanged();
        renderPropertiesBar();
        return;
      }
      const addChip = e.target.closest('[data-add-chip]');
      if (addChip) {
        const k = addChip.dataset.addChip;
        const val = prompt(`Добавить значение в ${k}:`);
        if (val && val.trim()) {
          if (!Array.isArray(docState.props[k])) docState.props[k] = [];
          docState.props[k].push(val.trim().replace(/^#/, ''));
          notifyChanged();
          renderPropertiesBar();
        }
        return;
      }
      const delChip = e.target.closest('[data-del-chip]');
      if (delChip) {
        const k = delChip.dataset.delChip;
        const idx = Number(delChip.dataset.chipIdx);
        if (Array.isArray(docState.props[k])) {
          docState.props[k].splice(idx, 1);
          notifyChanged();
          renderPropertiesBar();
        }
        return;
      }
      const delProp = e.target.closest('[data-del-prop]');
      if (delProp) {
        const k = delProp.dataset.delProp;
        docState.propOrder = docState.propOrder.filter((x) => x !== k);
        delete docState.props[k];
        notifyChanged();
        renderPropertiesBar();
      }
    });

    document.getElementById('notion-props-bar')?.addEventListener('input', (e) => {
      const inp = e.target.closest('[data-edit-prop]');
      if (inp) {
        docState.props[inp.dataset.editProp] = inp.value;
        notifyChanged();
      }
    });

    // Prevent touch/mouse blur on floating suggestion menus so mobile keyboard stays open
    const slashEl = document.getElementById('slash-menu');
    slashEl?.addEventListener('mousedown', (e) => e.preventDefault());
    slashEl?.addEventListener('click', (e) => {
      const item = e.target.closest('[data-slash-cmd]');
      if (item) {
        e.preventDefault();
        e.stopPropagation();
        applySlashCommand(item.dataset.slashCmd);
      }
    });

    const bacEl = document.getElementById('block-ac-popup');
    bacEl?.addEventListener('mousedown', (e) => e.preventDefault());
    bacEl?.addEventListener('click', (e) => {
      const item = e.target.closest('[data-bac-idx]');
      if (item) {
        e.preventDefault();
        e.stopPropagation();
        applyBlockAc(Number(item.dataset.bacIdx));
      }
    });

    document.getElementById('selection-bubble')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-bubble]');
      if (btn) applyBubbleWrap(btn.dataset.bubble);
    });

    document.getElementById('block-context-menu')?.addEventListener('click', (e) => {
      const act = e.target.closest('[data-blk-action]');
      if (!act || !blockMenuId) return;
      const idx = docState.blocks.findIndex((b) => b.id === blockMenuId);
      if (idx === -1) return;
      const action = act.dataset.blkAction;

      if (action === 'up' && idx > 0) {
        [docState.blocks[idx - 1], docState.blocks[idx]] = [docState.blocks[idx], docState.blocks[idx - 1]];
      } else if (action === 'down' && idx < docState.blocks.length - 1) {
        [docState.blocks[idx + 1], docState.blocks[idx]] = [docState.blocks[idx], docState.blocks[idx + 1]];
      } else if (action === 'dup') {
        const copy = JSON.parse(JSON.stringify(docState.blocks[idx]));
        copy.id = uid();
        docState.blocks.splice(idx + 1, 0, copy);
      } else if (action === 'delete') {
        docState.blocks.splice(idx, 1);
        if (docState.blocks.length === 0) docState.blocks.push(makeBlock('paragraph', { text: '' }));
      } else if (action.startsWith('turn:')) {
        docState.blocks[idx].type = action.slice(5);
      }
      closeBlockContextMenu();
      notifyChanged();
      renderBlocks();
    });

    // Global click outside closes floating menus (never fight mobile keyboard bar!)
    document.addEventListener('mousedown', (e) => {
      if (
        !e.target.closest('#slash-menu') &&
        !e.target.closest('#mobile-kb-bar') &&
        !e.target.closest('#mobile-kb-submenu') &&
        !e.target.closest('[data-blk-add]') &&
        !e.target.closest('#btn-append-block') &&
        !e.target.closest('[data-md-slash]')
      ) {
        if (slashState.open && !e.target.closest('textarea[data-blk-ta], [data-blk-live]')) closeSlashMenu();
      }
      if (!e.target.closest('#block-context-menu') && !e.target.closest('[data-blk-menu]')) {
        closeBlockContextMenu();
      }
      if (!e.target.closest('#selection-bubble') && !e.target.closest('textarea')) {
        document.getElementById('selection-bubble')?.classList.add('hidden');
      }
    });

    // "+ Добавить блок" button in canvas footer
    document.getElementById('btn-append-block')?.addEventListener('click', (e) => {
      const nb = makeBlock('paragraph', { text: '' });
      docState.blocks.push(nb);
      notifyChanged();
      focusBlock(nb.id, 0);
      const ta = containerEl?.querySelector(`textarea[data-blk-ta="${nb.id}"]`);
      openSlashMenu(nb.id, ta || e.currentTarget, '', -1);
    });
  }

  function getActiveBlockAndTa() {
    const focused = document.activeElement;
    if (focused && focused.tagName === 'TEXTAREA' && focused.dataset?.blkTa) {
      const fb = docState.blocks.find((x) => x.id === focused.dataset.blkTa);
      if (fb) {
        activeBlockId = fb.id;
        return { block: fb, ta: focused };
      }
    }
    if (activeBlockId) {
      const existingBlock = docState.blocks.find((x) => x.id === activeBlockId);
      const existingTa = containerEl?.querySelector(`textarea[data-blk-ta="${activeBlockId}"]`);
      if (existingBlock && existingTa) {
        return { block: existingBlock, ta: existingTa };
      }
    }
    let b = activeBlockId ? docState.blocks.find((x) => x.id === activeBlockId) : null;
    if (!b) b = docState.blocks[docState.blocks.length - 1];
    if (!b) {
      b = makeBlock('paragraph', { text: '' });
      docState.blocks.push(b);
      notifyChanged();
    }
    focusBlock(b.id, 'end');
    const ta = containerEl?.querySelector(`textarea[data-blk-ta="${b.id}"]`);
    return { block: b, ta };
  }

  function hasMarkerAround(text, start, end, wrapStr) {
    const wl = wrapStr.length;
    if (start < wl || end + wl > text.length) return false;
    if (text.slice(start - wl, start) !== wrapStr || text.slice(end, end + wl) !== wrapStr) return false;
    if (wrapStr === '*') {
      const doubleAround =
        start >= 2 && end + 2 <= text.length && text.slice(start - 2, start) === '**' && text.slice(end, end + 2) === '**';
      const tripleAround =
        start >= 3 && end + 3 <= text.length && text.slice(start - 3, start) === '***' && text.slice(end, end + 3) === '***';
      if (doubleAround && !tripleAround) return false;
    }
    return true;
  }

  function hasMarkerInside(sel, wrapStr) {
    const wl = wrapStr.length;
    if (sel.length < wl * 2 || !sel.startsWith(wrapStr) || !sel.endsWith(wrapStr)) return false;
    if (wrapStr === '*') {
      const doubleIn = sel.length >= 4 && sel.startsWith('**') && sel.endsWith('**');
      const tripleIn = sel.length >= 6 && sel.startsWith('***') && sel.endsWith('***');
      if (doubleIn && !tripleIn) return false;
    }
    return true;
  }

  function applyToggleWrapOnTextarea(ta, wrapStr) {
    const s = ta.selectionStart;
    const en = ta.selectionEnd;
    const val = ta.value;
    const wl = wrapStr.length;

    if (en > s) {
      const sel = val.slice(s, en);
      if (hasMarkerInside(sel, wrapStr)) {
        const inner = sel.slice(wl, sel.length - wl);
        ta.setRangeText(inner, s, en, 'select');
      } else if (hasMarkerAround(val, s, en, wrapStr)) {
        ta.setRangeText(sel, s - wl, en + wl, 'select');
      } else {
        ta.setRangeText(`${wrapStr}${sel}${wrapStr}`, s, en, 'end');
        try { ta.setSelectionRange(s + wl, en + wl); } catch {}
      }
    } else {
      ta.setRangeText(`${wrapStr}${wrapStr}`, s, s, 'end');
      try { ta.setSelectionRange(s + wl, s + wl); } catch {}
    }
  }

  function toggleSlashFromToolbar(anchorEl) {
    if (slashState.open) {
      closeSlashMenu();
      return;
    }
    const { block, ta } = getActiveBlockAndTa();
    openSlashMenu(block.id, ta || anchorEl, '', -1);
  }

  function transformActiveBlock(type) {
    const { block, ta } = getActiveBlockAndTa();
    const caret = ta ? ta.selectionStart : 'end';
    block.type = block.type === type ? 'paragraph' : type;
    if (block.type === 'todo') block.checked = false;
    notifyChanged();
    focusBlock(block.id, caret);
  }

  function indentActiveBlock(delta) {
    const { block, ta } = getActiveBlockAndTa();
    const caret = ta ? ta.selectionStart : 'end';
    if (!['todo', 'bullet', 'numbered'].includes(block.type)) {
      if (delta > 0) block.type = 'bullet';
    }
    block.indent = Math.max(0, Math.min(4, (block.indent || 0) + delta));
    notifyChanged();
    focusBlock(block.id, caret);
  }

  function wrapActiveBlockSelection(wrapStr) {
    const { block, ta } = getActiveBlockAndTa();
    if (!ta) return;
    applyToggleWrapOnTextarea(ta, wrapStr);
    block.text = ta.value;
    autoGrow(ta);
    notifyChanged();
    ta.focus();
  }

  function insertIntoActiveBlock(text) {
    const { block, ta } = getActiveBlockAndTa();
    if (!ta) return;
    const s = ta.selectionStart;
    ta.setRangeText(text, s, ta.selectionEnd, 'end');
    block.text = ta.value;
    autoGrow(ta);
    checkBlockAutocomplete(block.id, ta);
    notifyChanged();
    ta.focus();
  }

  function appendOrInsertText(text) {
    const clean = String(text || '').trim();
    if (!clean) return;
    const liveEl = activeBlockId ? containerEl?.querySelector(`[data-blk-live="${activeBlockId}"]`) : null;
    if (liveEl) {
      const b = docState.blocks.find((x) => x.id === activeBlockId);
      if (b) {
        const sel = getLiveSelection(liveEl);
        const raw = readLiveText(liveEl);
        const sepBefore = sel.start > 0 && !/\s$/.test(raw.slice(0, sel.start)) ? ' ' : '';
        const ins = `${sepBefore}${clean} `;
        const nextText = raw.slice(0, sel.start) + ins + raw.slice(sel.end);
        const nextCaret = sel.start + ins.length;
        b.text = nextText;
        liveEl.innerHTML = renderLiveBlockHtml(nextText, nextCaret, nextCaret);
        liveEl.dataset.liveKey = activeTokenKey(parseInlineTokens(nextText), nextCaret, nextCaret);
        setLiveSelection(liveEl, nextCaret, nextCaret);
        notifyChanged();
        return;
      }
    }
    const ta = activeBlockId ? containerEl?.querySelector(`textarea[data-blk-ta="${activeBlockId}"]`) : null;
    if (ta) {
      const b = docState.blocks.find((x) => x.id === activeBlockId);
      if (b) {
        const s = ta.selectionStart;
        const sepBefore = s > 0 && !/\s$/.test(ta.value.slice(0, s)) ? ' ' : '';
        ta.setRangeText(`${sepBefore}${clean} `, s, ta.selectionEnd, 'end');
        b.text = ta.value;
        autoGrow(ta);
        notifyChanged();
        return;
      }
    }
    const nb = makeBlock('paragraph', { text: clean });
    docState.blocks.push(nb);
    activeBlockId = nb.id;
    notifyChanged();
    renderBlocks();
  }

  return {
    parseMarkdownToDoc,
    serializeDocToMarkdown,
    loadMarkdown,
    getMarkdown,
    undo,
    redo,
    appendOrInsertText,
    openSlashMenu,
    closeSlashMenu,
    toggleSlashFromToolbar,
    transformActiveBlock,
    indentActiveBlock,
    wrapActiveBlockSelection,
    insertIntoActiveBlock,
    applyToggleWrapOnTextarea,
    parseInlineTokens,
    renderInlineHtml,
    renderLiveBlockHtml,
    isMenuOpen: () => Boolean(slashState.open || acState.open || blockMenuId),
    bindEvents
  };
})();
