window.ObsUpdater = (() => {
  const APP_VERSION = '2.10.0';
  const REPO = 'dffdgdg/tempo';
  const AUTO_KEY = 'obs_auto_check_updates';
  const LAST_CHECK_KEY = 'obs_last_update_check';
  const DISMISSED_KEY = 'obs_dismissed_update_tag';
  const CHECK_INTERVAL_MS = 60 * 60 * 1000;

  let pendingUpdate = null; // { version, tag, url, label, kind: 'desktop'|'android'|'sw', downloadedPath?: string }
  let swRegistration = null;
  let downloadingTag = null;

  function detectPlatform() {
    if (window.__TAURI__ || window.__TAURI_INTERNALS__) return 'desktop';
    if (window.Capacitor?.isNativePlatform?.()) return 'android';
    return 'web';
  }

  function platformLabel(p) {
    if (p === 'desktop') return 'Windows';
    if (p === 'android') return 'Android';
    return 'Web / PWA';
  }

  function parseSemver(raw) {
    const clean = String(raw || '')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0];
    const parts = clean.split('.').map((n) => parseInt(n, 10));
    if (parts.length === 0 || parts.some((n) => Number.isNaN(n))) return [0, 0, 0];
    return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
  }

  function compareSemver(a, b) {
    const pa = parseSemver(a);
    const pb = parseSemver(b);
    for (let i = 0; i < 3; i++) {
      if (pa[i] > pb[i]) return 1;
      if (pa[i] < pb[i]) return -1;
    }
    return 0;
  }

  async function getCurrentVersion() {
    if (detectPlatform() === 'desktop') {
      try {
        const v = await window.__TAURI__?.app?.getVersion?.();
        if (v) return v;
      } catch {}
    }
    return APP_VERSION;
  }

  function setStatus(text, isUpdate = false) {
    const box = document.getElementById('upd-status-box');
    const installBtn = document.getElementById('btn-upd-install');
    if (box) {
      box.textContent = text;
      box.classList.toggle('upd-available', isUpdate);
    }
    if (installBtn) {
      installBtn.classList.toggle('hidden', !pendingUpdate);
      if (pendingUpdate) {
        if (pendingUpdate.kind === 'sw') installBtn.textContent = 'Обновить сейчас';
        else if (pendingUpdate.downloadedPath) {
          installBtn.textContent = `Перезапустить (v${pendingUpdate.version})`;
        } else if (pendingUpdate.kind === 'desktop' && String(pendingUpdate.url || '').toLowerCase().endsWith('.exe')) {
          installBtn.textContent = `Скачать и обновить v${pendingUpdate.version}`;
        } else {
          installBtn.textContent = `Скачать v${pendingUpdate.version}`;
        }
      }
    }
  }

  function showBanner(upd) {
    const banner = document.getElementById('update-banner');
    const titleEl = document.getElementById('upd-banner-title');
    const subEl = document.getElementById('upd-banner-sub');
    const goBtn = document.getElementById('btn-upd-banner-go');
    if (!banner || !upd) return;
    if (titleEl) {
      titleEl.textContent = upd.downloadedPath
        ? `Обновление v${upd.version} готово`
        : upd.kind === 'sw'
          ? 'Доступно обновление'
          : `Доступна версия v${upd.version}`;
    }
    if (subEl) {
      subEl.textContent = upd.label || 'Нажмите «Перезапустить», чтобы применить';
    }
    if (goBtn) {
      goBtn.textContent = upd.downloadedPath || upd.kind === 'sw' ? 'Перезапустить' : 'Обновить';
    }
    banner.classList.remove('hidden');
  }

  function hideBanner() {
    document.getElementById('update-banner')?.classList.add('hidden');
  }

  async function openReleaseUrl(url) {
    if (!url || !url.startsWith(`https://github.com/${REPO}/`)) {
      window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }
    const plat = detectPlatform();
    if (plat === 'desktop' && window.__TAURI__?.core?.invoke) {
      try {
        await window.__TAURI__.core.invoke('open_release_url', { url });
        return;
      } catch {}
    }
    if (plat === 'android' && window.Capacitor?.Plugins?.Browser?.open) {
      try {
        await window.Capacitor.Plugins.Browser.open({ url });
        return;
      } catch {}
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  async function backgroundDownloadDesktopUpdate(upd, { showAfter = true } = {}) {
    if (!upd || upd.kind !== 'desktop' || !String(upd.url || '').toLowerCase().endsWith('.exe')) return false;
    if (!window.__TAURI__?.core?.invoke) return false;
    if (upd.downloadedPath) return true;
    if (downloadingTag === upd.tag) return false;
    downloadingTag = upd.tag;
    setStatus(`Загружаю обновление v${upd.version} в фоне…`, true);
    try {
      const localPath = await window.__TAURI__.core.invoke('download_desktop_update', {
        url: upd.url,
        version: upd.version
      });
      downloadingTag = null;
      if (!pendingUpdate || pendingUpdate.tag !== upd.tag) return false;
      pendingUpdate.downloadedPath = localPath;
      pendingUpdate.label = 'Скачано в фоне — нажмите «Перезапустить» для установки';
      setStatus(`Обновление v${upd.version} готово к установке`, true);
      if (showAfter) showBanner(pendingUpdate);
      return true;
    } catch {
      downloadingTag = null;
      return false;
    }
  }

  async function installUpdate() {
    if (!pendingUpdate) return;
    if (pendingUpdate.kind === 'sw') {
      if (swRegistration?.waiting) {
        swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
      }
      window.location.reload();
      return;
    }
    if (
      pendingUpdate.kind === 'desktop' &&
      String(pendingUpdate.url || '').toLowerCase().endsWith('.exe') &&
      window.__TAURI__?.core?.invoke
    ) {
      const btn = document.getElementById('btn-upd-install');
      const bBtn = document.getElementById('btn-upd-banner-go');
      if (btn) btn.disabled = true;
      if (bBtn) bBtn.disabled = true;
      try {
        if (pendingUpdate.downloadedPath) {
          setStatus(`Перезапуск и установка v${pendingUpdate.version}…`, true);
          await window.__TAURI__.core.invoke('apply_desktop_update', { path: pendingUpdate.downloadedPath });
          return;
        }
        setStatus(`Скачиваю v${pendingUpdate.version} в фоне…`, true);
        const ok = await backgroundDownloadDesktopUpdate(pendingUpdate, { showAfter: false });
        if (ok && pendingUpdate.downloadedPath) {
          setStatus(`Перезапуск и установка v${pendingUpdate.version}…`, true);
          await window.__TAURI__.core.invoke('apply_desktop_update', { path: pendingUpdate.downloadedPath });
          return;
        }
        await window.__TAURI__.core.invoke('install_desktop_update', { url: pendingUpdate.url });
        return;
      } catch (err) {
        if (btn) btn.disabled = false;
        if (bBtn) bBtn.disabled = false;
        const msg = String(err || '');
        if (!msg.includes('not found') && !msg.includes('unknown')) {
          setStatus(`Автоустановка не удалась: ${msg}`, true);
        }
      }
    }
    hideBanner();
    await openReleaseUrl(pendingUpdate.url);
    window.ObsApp?.showToast?.(
      pendingUpdate.kind === 'desktop'
        ? 'Открыта загрузка установщика — запустите .exe для обновления'
        : 'Открыта загрузка APK — подтвердите установку на телефоне'
    );
  }

  async function findLatestGitHubRelease(kind) {
    const resp = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=15`, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store'
    });
    if (!resp.ok) throw new Error(`GitHub API: ${resp.status}`);
    const releases = await resp.json();
    const assetMatch = (r) => {
      const assets = r.assets || [];
      if (kind === 'desktop') {
        const exe = assets.find((a) => String(a.name).endsWith('.exe'));
        const msi = assets.find((a) => String(a.name).endsWith('.msi'));
        return exe?.browser_download_url || msi?.browser_download_url || null;
      }
      const apk = assets.find((a) => String(a.name).endsWith('.apk'));
      return apk?.browser_download_url || null;
    };
    const matching = (releases || [])
      .filter((r) => !r.draft && !r.prerelease && assetMatch(r))
      .sort((a, b) => compareSemver(b.tag_name, a.tag_name));
    const best = matching[0];
    if (!best) return null;
    return {
      tag: best.tag_name,
      version: String(best.tag_name).replace(/^v/i, '').replace(/-(desktop|android)$/i, ''),
      url: assetMatch(best) || best.html_url
    };
  }

  async function checkForUpdates({ manual = false } = {}) {
    const plat = detectPlatform();
    const curVer = await getCurrentVersion();
    const verEl = document.getElementById('upd-current-version');
    if (verEl) verEl.textContent = `v${curVer} · ${platformLabel(plat)}`;

    if (manual) setStatus('Проверяю обновления...');
    try {
      localStorage.setItem(LAST_CHECK_KEY, String(Date.now()));

      if (plat === 'web') {
        if ('serviceWorker' in navigator) {
          swRegistration = (await navigator.serviceWorker.getRegistration()) || swRegistration;
          if (swRegistration) await swRegistration.update();
          if (swRegistration?.waiting) {
            pendingUpdate = { kind: 'sw', version: 'новая', tag: 'sw-waiting', label: 'Перезагрузите страницу для применения' };
            setStatus('Доступно обновление веб-приложения', true);
            showBanner(pendingUpdate);
            return;
          }
        }
        try {
          const latest = await findLatestGitHubRelease('desktop');
          if (latest && compareSemver(latest.version, curVer) > 0) {
            pendingUpdate = { kind: 'web-gh', version: latest.version, tag: latest.tag, url: latest.url, label: 'Доступна новая сборка на GitHub' };
            setStatus(`Доступна версия v${latest.version} (текущая v${curVer})`, true);
            const dismissed = localStorage.getItem(DISMISSED_KEY);
            if (manual || dismissed !== latest.tag) showBanner(pendingUpdate);
            return;
          }
        } catch {}
        pendingUpdate = null;
        setStatus(`Установлена актуальная версия (v${curVer})`);
        if (manual) window.ObsApp?.showToast?.(`У вас последняя версия (v${curVer})`);
        return;
      }

      const latest = await findLatestGitHubRelease(plat);
      if (latest && compareSemver(latest.version, curVer) > 0) {
        pendingUpdate = {
          kind: plat,
          version: latest.version,
          tag: latest.tag,
          url: latest.url,
          label: plat === 'desktop' ? 'Нажмите, чтобы обновить и перезапустить Tempo' : 'Скачать новый APK'
        };
        const dismissed = localStorage.getItem(DISMISSED_KEY);
        const shouldShow = manual || dismissed !== latest.tag;
        if (plat === 'desktop' && String(latest.url || '').toLowerCase().endsWith('.exe') && window.__TAURI__?.core?.invoke) {
          const startedBg = await backgroundDownloadDesktopUpdate(pendingUpdate, { showAfter: shouldShow });
          if (!startedBg) {
            setStatus(`Доступна новая версия: v${latest.version} (текущая v${curVer})`, true);
            if (shouldShow) showBanner(pendingUpdate);
          }
          return;
        }
        setStatus(`Доступна новая версия: v${latest.version} (текущая v${curVer})`, true);
        if (shouldShow) {
          showBanner(pendingUpdate);
        }
        return;
      }

      pendingUpdate = null;
      hideBanner();
      setStatus(`Установлена последняя версия (v${curVer})`);
      if (manual) window.ObsApp?.showToast?.(`У вас последняя версия (v${curVer})`);
    } catch (err) {
      setStatus(`Не удалось проверить обновления: ${err.message || err}`);
      if (manual) window.ObsApp?.showToast?.('Не удалось связаться с GitHub');
    }
  }

  function bindEvents() {
    const plat = detectPlatform();
    getCurrentVersion().then((v) => {
      const verEl = document.getElementById('upd-current-version');
      if (verEl) verEl.textContent = `v${v} · ${platformLabel(plat)}`;
    });

    const autoCb = document.getElementById('upd-auto-check');
    if (autoCb) {
      autoCb.checked = localStorage.getItem(AUTO_KEY) !== '0';
      autoCb.addEventListener('change', () => {
        localStorage.setItem(AUTO_KEY, autoCb.checked ? '1' : '0');
      });
    }

    document.getElementById('btn-upd-check')?.addEventListener('click', () => checkForUpdates({ manual: true }));
    document.getElementById('btn-upd-install')?.addEventListener('click', installUpdate);
    document.getElementById('btn-upd-banner-go')?.addEventListener('click', installUpdate);
    document.getElementById('btn-upd-banner-close')?.addEventListener('click', () => {
      if (pendingUpdate?.tag) localStorage.setItem(DISMISSED_KEY, pendingUpdate.tag);
      hideBanner();
    });

    // Detect newly waiting Service Worker on Web/PWA automatically
    if (plat === 'web' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistration().then((reg) => {
        if (!reg) return;
        swRegistration = reg;
        const onWaiting = () => {
          pendingUpdate = { kind: 'sw', version: 'новая', tag: 'sw-waiting', label: 'Перезагрузите страницу для применения' };
          setStatus('Доступно обновление веб-приложения', true);
          showBanner(pendingUpdate);
        };
        if (reg.waiting) onWaiting();
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing;
          if (!nw) return;
          nw.addEventListener('statechange', () => {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) onWaiting();
          });
        });
      }).catch(() => {});
    }

    // Silent startup check (max once per hour)
    if (localStorage.getItem(AUTO_KEY) !== '0') {
      const last = Number(localStorage.getItem(LAST_CHECK_KEY) || 0);
      if (Date.now() - last > CHECK_INTERVAL_MS) {
        setTimeout(() => checkForUpdates({ manual: false }), 4000);
      }
    }
  }

  return {
    APP_VERSION,
    compareSemver,
    detectPlatform,
    checkForUpdates,
    installUpdate,
    bindEvents
  };
})();
