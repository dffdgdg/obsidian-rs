/* Fast In-Browser Inverted Full-Text Search Index (RU + EN, weighted ranking, snippet highlights) */
window.ObsSearch = (() => {
  const TOKEN_RE = /[A-Za-zА-Яа-яЁё0-9_]+/g;
  const docs = new Map(); // path -> { path, title, folder, tags, content, tokensTitle, tokensTags, tokensBody }
  const inverted = new Map(); // token -> Set(path)

  function tokenize(text) {
    const out = [];
    const low = String(text || '').toLowerCase();
    for (const m of low.matchAll(TOKEN_RE)) {
      if (m[0].length >= 1) out.push(m[0]);
    }
    return out;
  }

  function removeDoc(path) {
    const prev = docs.get(path);
    if (!prev) return;
    for (const tok of prev.allTokens) {
      const set = inverted.get(tok);
      if (set) {
        set.delete(path);
        if (set.size === 0) inverted.delete(tok);
      }
    }
    docs.delete(path);
  }

  function indexDoc(doc) {
    const path = doc?.meta?.path || doc?.path;
    if (!path) return;
    removeDoc(path);

    const title = doc.meta?.title || path.split('/').pop().replace(/\.md$/i, '');
    const folder = doc.meta?.folder || '';
    const tags = Array.isArray(doc.meta?.tags) ? doc.meta.tags : [];
    const content = doc.content || '';

    const tokensTitle = new Set(tokenize(title));
    const tokensFolder = new Set(tokenize(folder));
    const tokensTags = new Set(tokenize(tags.join(' ')));
    const tokensBody = new Set(tokenize(content));
    const allTokens = new Set([...tokensTitle, ...tokensFolder, ...tokensTags, ...tokensBody]);

    docs.set(path, { path, title, folder, tags, content, tokensTitle, tokensFolder, tokensTags, tokensBody, allTokens });
    for (const tok of allTokens) {
      let set = inverted.get(tok);
      if (!set) { set = new Set(); inverted.set(tok, set); }
      set.add(path);
    }
  }

  function rebuild(docList) {
    docs.clear();
    inverted.clear();
    for (const d of docList || []) indexDoc(d);
  }

  function escapeHtml(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function makeSnippet(content, terms) {
    const clean = String(content || '').replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    let pos = -1;
    const low = clean.toLowerCase();
    for (const t of terms) {
      const idx = low.indexOf(t);
      if (idx !== -1 && (pos === -1 || idx < pos)) pos = idx;
    }
    const start = Math.max(0, pos - 36);
    const slice = clean.slice(start, start + 120);
    let safe = escapeHtml((start > 0 ? '…' : '') + slice + (start + 120 < clean.length ? '…' : ''));
    for (const t of terms) {
      if (t.length < 2) continue;
      const re = new RegExp(`(${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
      safe = safe.replace(re, '<mark>$1</mark>');
    }
    return safe;
  }

  function search(rawQuery, { tag = null, folder = null, limit = 30 } = {}) {
    const qParts = String(rawQuery || '').trim().split(/\s+/).filter(Boolean);
    const terms = [];
    let tagFilter = tag ? String(tag).toLowerCase().replace(/^#/, '') : null;
    let folderFilter = folder ? String(folder).toLowerCase() : null;

    for (const p of qParts) {
      const low = p.toLowerCase();
      if (low.startsWith('tag:')) tagFilter = low.slice(4).replace(/^#/, '');
      else if (low.startsWith('#') && low.length > 1) tagFilter = low.slice(1);
      else if (low.startsWith('folder:')) folderFilter = low.slice(7);
      else terms.push(...tokenize(low));
    }

    const candidates = [];
    if (terms.length > 0) {
      // Prefix lookup across indexed tokens for the rarest/first term
      const matchedSets = terms.map((term) => {
        const union = new Set();
        const exact = inverted.get(term);
        if (exact) for (const p of exact) union.add(p);
        if (term.length >= 2) {
          for (const [tok, set] of inverted.entries()) {
            if (tok.startsWith(term)) for (const p of set) union.add(p);
          }
        }
        return union;
      });
      matchedSets.sort((a, b) => a.size - b.size);
      for (const path of matchedSets[0]) {
        if (matchedSets.every((s) => s.has(path))) candidates.push(path);
      }
    } else {
      for (const path of docs.keys()) candidates.push(path);
    }

    const scored = [];
    for (const path of candidates) {
      const rec = docs.get(path);
      if (!rec) continue;
      if (tagFilter && !rec.tags.some((t) => t.toLowerCase() === tagFilter || t.toLowerCase().startsWith(`${tagFilter}/`))) {
        continue;
      }
      if (folderFilter && !rec.folder.toLowerCase().includes(folderFilter)) continue;

      let score = 0;
      const titleLow = rec.title.toLowerCase();
      const hasTokOrPrefix = (set, term) => {
        if (set.has(term)) return 2;
        if (term.length >= 2) {
          for (const tok of set) if (tok.startsWith(term)) return 1;
        }
        return 0;
      };
      for (const t of terms) {
        if (titleLow === t) score += 20;
        else if (titleLow.includes(t)) score += 8;
        score += hasTokOrPrefix(rec.tokensTitle, t) * 5;
        score += hasTokOrPrefix(rec.tokensTags, t) * 4;
        score += hasTokOrPrefix(rec.tokensFolder, t) * 2;
        score += hasTokOrPrefix(rec.tokensBody, t);
      }
      scored.push({
        path: rec.path,
        title: rec.title,
        folder: rec.folder,
        score,
        snippet: terms.length ? makeSnippet(rec.content, terms) : escapeHtml(rec.content.slice(0, 100))
      });
    }

    scored.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
    return scored.slice(0, limit);
  }

  return { rebuild, indexDoc, removeDoc, search, size: () => docs.size };
})();
