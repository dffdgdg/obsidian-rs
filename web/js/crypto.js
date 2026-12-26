/* Optional Client-Side End-to-End Encryption (Web Crypto API: PBKDF2-SHA256 + AES-256-GCM) */
window.ObsCrypto = (() => {
  const PREFIX = 'OBSIDIAN_RS_E2EE:v1:';
  const LS_ENABLED = 'obs_e2ee_enabled';
  const LS_CANARY = 'obs_e2ee_canary';
  const ITERATIONS = 150000;

  let sessionPassphrase = null; // kept strictly in memory while unlocked

  function bytesToB64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function getSubtle() {
    const s = globalThis.crypto?.subtle;
    if (!s) throw new Error('Web Crypto API недоступен (требуется HTTPS или localhost)');
    return s;
  }

  async function deriveKey(passphrase, saltBytes) {
    const subtle = getSubtle();
    const enc = new TextEncoder();
    const baseKey = await subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey(
      { name: 'PBKDF2', salt: saltBytes, iterations: ITERATIONS, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  function isEncryptedText(text) {
    return typeof text === 'string' && text.startsWith(PREFIX);
  }

  function isEnabled() {
    return localStorage.getItem(LS_ENABLED) === '1';
  }

  function isUnlocked() {
    return Boolean(sessionPassphrase);
  }

  async function encryptWithPassphrase(plaintext, passphrase) {
    const subtle = getSubtle();
    const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(passphrase, salt);
    const ctBuf = await subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(String(plaintext ?? '')));
    return `${PREFIX}${bytesToB64(salt)}:${bytesToB64(iv)}:${bytesToB64(new Uint8Array(ctBuf))}`;
  }

  async function decryptWithPassphrase(envelope, passphrase) {
    if (!isEncryptedText(envelope)) return envelope;
    const subtle = getSubtle();
    const parts = envelope.slice(PREFIX.length).trim().split(':');
    if (parts.length !== 3) throw new Error('Повреждённый формат E2EE-заметки');
    const [saltB64, ivB64, ctB64] = parts;
    const salt = b64ToBytes(saltB64);
    const iv = b64ToBytes(ivB64);
    const ct = b64ToBytes(ctB64);
    const key = await deriveKey(passphrase, salt);
    const plainBuf = await subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
    return new TextDecoder().decode(plainBuf);
  }

  async function encryptIfEnabled(text) {
    if (!isEnabled()) return text;
    if (!sessionPassphrase) {
      throw new Error('E2EE включено, но хранилище заблокировано — введите мастер-пароль во вкладке «Синхр»');
    }
    if (isEncryptedText(text)) return text;
    return encryptWithPassphrase(text, sessionPassphrase);
  }

  async function decryptIfEncrypted(text) {
    if (!isEncryptedText(text)) return { text, locked: false };
    if (!sessionPassphrase) return { text, locked: true };
    const plain = await decryptWithPassphrase(text, sessionPassphrase);
    return { text: plain, locked: false };
  }

  async function enable(passphrase) {
    const pw = String(passphrase || '');
    if (pw.length < 6) throw new Error('Мастер-пароль должен быть не короче 6 символов');
    const canary = await encryptWithPassphrase('OBSIDIAN_RS_CANARY_OK', pw);
    localStorage.setItem(LS_CANARY, canary);
    localStorage.setItem(LS_ENABLED, '1');
    sessionPassphrase = pw;
    renderUi();
  }

  async function unlock(passphrase) {
    const pw = String(passphrase || '');
    const canary = localStorage.getItem(LS_CANARY);
    if (canary) {
      const check = await decryptWithPassphrase(canary, pw);
      if (check !== 'OBSIDIAN_RS_CANARY_OK') throw new Error('Неверный мастер-пароль');
    }
    sessionPassphrase = pw;
    renderUi();
  }

  function lock() {
    sessionPassphrase = null;
    renderUi();
  }

  function disable() {
    sessionPassphrase = null;
    localStorage.removeItem(LS_ENABLED);
    localStorage.removeItem(LS_CANARY);
    renderUi();
  }

  function renderUi() {
    const stBox = document.getElementById('e2ee-status-box');
    const btnEnable = document.getElementById('btn-e2ee-enable');
    const btnUnlock = document.getElementById('btn-e2ee-unlock');
    const btnLock = document.getElementById('btn-e2ee-lock');
    const btnDisable = document.getElementById('btn-e2ee-disable');
    const en = isEnabled();
    const unl = isUnlocked();

    btnEnable?.classList.toggle('hidden', en);
    btnUnlock?.classList.toggle('hidden', !en || unl);
    btnLock?.classList.toggle('hidden', !en || !unl);
    btnDisable?.classList.toggle('hidden', !en);

    if (stBox) {
      if (!en) {
        stBox.innerHTML = '<span class="muted">Выключено — заметки хранятся в облаке как обычные .md файлы.</span>';
      } else if (unl) {
        stBox.innerHTML = '<span class="status-badge free"><span class="status-dot"></span> E2EE включено и разблокировано</span> <span class="muted">(AES-256-GCM перед отправкой в облако)</span>';
      } else {
        stBox.innerHTML = '<span class="status-badge tentative">E2EE включено — введите мастер-пароль для синхронизации</span>';
      }
    }
  }

  function bindEvents() {
    renderUi();
    document.getElementById('btn-e2ee-enable')?.addEventListener('click', async () => {
      const pw = document.getElementById('e2ee-pass-input')?.value || '';
      try {
        await enable(pw);
        const inp = document.getElementById('e2ee-pass-input');
        if (inp) inp.value = '';
        window.ObsApp?.showToast('E2EE-шифрование включено! При следующей синхронизации заметки будут зашифрованы.');
      } catch (err) {
        window.ObsApp?.showToast(err.message);
      }
    });
    document.getElementById('btn-e2ee-unlock')?.addEventListener('click', async () => {
      const pw = document.getElementById('e2ee-pass-input')?.value || '';
      try {
        await unlock(pw);
        const inp = document.getElementById('e2ee-pass-input');
        if (inp) inp.value = '';
        window.ObsApp?.showToast('E2EE разблокировано в текущей сессии');
      } catch {
        window.ObsApp?.showToast('Неверный мастер-пароль E2EE');
      }
    });
    document.getElementById('btn-e2ee-lock')?.addEventListener('click', () => {
      lock();
      window.ObsApp?.showToast('Ключ E2EE очищен из памяти');
    });
    document.getElementById('btn-e2ee-disable')?.addEventListener('click', () => {
      if (!confirm('Отключить E2EE для новых отправок? Уже зашифрованные файлы в облаке лучше сначала расшифровать/синхронизировать.')) return;
      disable();
      window.ObsApp?.showToast('E2EE выключено');
    });
  }

  return {
    PREFIX,
    isEncryptedText,
    isEnabled,
    isUnlocked,
    encryptWithPassphrase,
    decryptWithPassphrase,
    encryptIfEnabled,
    decryptIfEncrypted,
    enable,
    unlock,
    lock,
    disable,
    renderUi,
    bindEvents
  };
})();
