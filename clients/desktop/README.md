# Obsidian RS Desktop (Tauri 2)

Нативный установщик для Windows (`.exe` NSIS и `.msi`), использующий общую папку [`../../web`](../../web) (как Android APK и GitHub Pages).

## Установка готовой сборки
Скачайте `Obsidian RS_*_x64-setup.exe` или `.msi` со страницы **GitHub Releases** (тег `v*-desktop`).
Приложение работает автономно через локальный `IndexedDB` + облачную синхронизацию (**GitHub Sync 2.0** или **Google Диск**).

## Локальная сборка
Требуются Node.js 22+, Rust stable и WebView2 (встроен в Windows 10/11).

```powershell
cd clients/desktop
npm install
npx tauri icon ../../web/icon.svg
npx tauri build --bundles nsis,msi
```

Готовые установщики появятся в `clients/desktop/src-tauri/target/release/bundle/`.
