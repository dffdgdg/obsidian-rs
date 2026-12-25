window.ObsDB = (() => {
  const DB_NAME = 'obsidian_rs_db';
  const DB_VERSION = 3;
  let dbPromise = null;
  const offlineMediaCache = new Map();

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('notes')) {
          db.createObjectStore('notes', { keyPath: 'path' });
        }
        if (!db.objectStoreNames.contains('friends')) {
          db.createObjectStore('friends', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('pendingNotes')) {
          db.createObjectStore('pendingNotes', { keyPath: 'path' });
        }
        if (!db.objectStoreNames.contains('pendingFriends')) {
          db.createObjectStore('pendingFriends', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('pendingAttachments')) {
          db.createObjectStore('pendingAttachments', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('mediaCache')) {
          db.createObjectStore('mediaCache', { keyPath: 'path' });
        }
        if (!db.objectStoreNames.contains('kvMeta')) {
          db.createObjectStore('kvMeta', { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function withStore(storeName, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const res = fn(store);
      tx.oncomplete = () => resolve(res && res.result !== undefined ? res.result : undefined);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function getAll(storeName) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async function getOne(storeName, key) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function replaceAllNotes(docs) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('notes', 'readwrite');
      const store = tx.objectStore('notes');
      store.clear();
      for (const doc of docs) {
        store.put({
          path: doc.meta.path,
          meta: doc.meta,
          content: doc.content,
          backlinks: doc.backlinks || [],
          outgoing_links: doc.outgoing_links || []
        });
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function putNote(doc) {
    return withStore('notes', 'readwrite', (s) =>
      s.put({
        path: doc.meta.path,
        meta: doc.meta,
        content: doc.content,
        backlinks: doc.backlinks || [],
        outgoing_links: doc.outgoing_links || []
      })
    );
  }

  async function deleteNote(path) {
    return withStore('notes', 'readwrite', (s) => s.delete(path));
  }

  async function replaceAllFriends(friends) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('friends', 'readwrite');
      const store = tx.objectStore('friends');
      store.clear();
      for (const f of friends) {
        store.put(f);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function putFriend(friend) {
    return withStore('friends', 'readwrite', (s) => s.put(friend));
  }

  async function deleteFriend(id) {
    return withStore('friends', 'readwrite', (s) => s.delete(id));
  }

  async function queueNoteChange(change) {
    return withStore('pendingNotes', 'readwrite', (s) => s.put(change));
  }

  async function clearPendingNotes() {
    return withStore('pendingNotes', 'readwrite', (s) => s.clear());
  }

  async function queueFriendOp(op) {
    return withStore('pendingFriends', 'readwrite', (s) => s.put(op));
  }

  async function clearPendingFriends() {
    return withStore('pendingFriends', 'readwrite', (s) => s.clear());
  }

  async function queueAttachment(att) {
    if (att?.placeholderPath && att?.dataUrl) {
      offlineMediaCache.set(att.placeholderPath, att.dataUrl);
    }
    return withStore('pendingAttachments', 'readwrite', (s) => s.put(att));
  }

  async function deletePendingAttachment(id, placeholderPath) {
    if (placeholderPath) offlineMediaCache.delete(placeholderPath);
    return withStore('pendingAttachments', 'readwrite', (s) => s.delete(id));
  }

  async function putMediaCache(path, dataUrl, md5Checksum = null) {
    if (!path || !dataUrl) return;
    offlineMediaCache.set(path, dataUrl);
    return withStore('mediaCache', 'readwrite', (s) =>
      s.put({ path, dataUrl, md5Checksum, updatedAt: Date.now() })
    );
  }

  async function getAllMediaCache() {
    return getAll('mediaCache');
  }

  async function getMeta(key, fallback = null) {
    const rec = await getOne('kvMeta', key);
    return rec ? rec.value : fallback;
  }

  async function setMeta(key, value) {
    return withStore('kvMeta', 'readwrite', (s) => s.put({ key, value }));
  }

  async function loadOfflineMediaCache() {
    try {
      offlineMediaCache.clear();
      const [cachedMedia, pendingAtts] = await Promise.all([
        getAll('mediaCache'),
        getAll('pendingAttachments')
      ]);
      for (const m of cachedMedia) {
        if (m?.path && m?.dataUrl) {
          offlineMediaCache.set(m.path, m.dataUrl);
        }
      }
      for (const att of pendingAtts) {
        if (att?.placeholderPath && att?.dataUrl) {
          offlineMediaCache.set(att.placeholderPath, att.dataUrl);
        }
      }
    } catch {}
  }

  function getOfflineMediaUrl(path) {
    return offlineMediaCache.get(path) || null;
  }

  return {
    getAllNotes: () => getAll('notes'),
    getNote: (path) => getOne('notes', path),
    replaceAllNotes,
    putNote,
    deleteNote,
    getAllFriends: () => getAll('friends'),
    getFriend: (id) => getOne('friends', id),
    replaceAllFriends,
    putFriend,
    deleteFriend,
    getPendingNotes: () => getAll('pendingNotes'),
    queueNoteChange,
    clearPendingNotes,
    getPendingFriends: () => getAll('pendingFriends'),
    queueFriendOp,
    clearPendingFriends,
    getPendingAttachments: () => getAll('pendingAttachments'),
    queueAttachment,
    deletePendingAttachment,
    putMediaCache,
    getAllMediaCache,
    getMeta,
    setMeta,
    loadOfflineMediaCache,
    getOfflineMediaUrl
  };
})();
