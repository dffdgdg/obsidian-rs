# Android-клиент Obsidian RS (Capacitor)

Этот каталог упаковывает **ту же самую папку `../../web`**, которая работает на GitHub Pages и внутри Rust-сервера, в устанавливаемый Android-файл **`.apk`**. Дублирования кода интерфейса нет, а деплой GitHub Pages остаётся полностью рабочим.

## Как получить `.apk` без установки Android SDK

В репозитории настроен workflow [`.github/workflows/build-android.yml`](../../.github/workflows/build-android.yml):

1. Автоматически запускается при пуше тега вида `v*` (например, `v0.9.1`) и прикрепляет готовый `obsidian-rs-android-debug.apk` в **GitHub Releases**.
2. Также запускается вручную: **Actions → Build Android APK → Run workflow** (скачать APK можно из Artifacts; галочка `create_release` создаст/обновит релиз).

> Сборка подписана стандартным Android debug-ключом, поэтому `.apk` устанавливается напрямую на любой телефон (Android попросит разрешить установку из этого источника).

## Что работает сразу из коробки
- Все заметки (Notion-блоки, Markdown, формулы LaTeX-lite, диаграммы Mermaid-lite, граф связей, База 2.0, быстрый поиск).
- Календарь друзей (`5/2`, `2/2`, `1/3`, ночные смены, повторяющиеся события, сетка `7×24`, импорт/экспорт `.ics`).
- Голосовые заметки (`RECORD_AUDIO` добавляется патчем `patch-android.mjs`).
- **GitHub Sync 2.0** (атомарные коммиты с медиа), **E2EE-шифрование (`AES-256-GCM`)**, экспорт/импорт `.json` и `.md`.
- Оффлайн-работа полностью автономно в `IndexedDB` (без GitHub Pages и без ПК).

## Важный нюанс про Google Диск в Android-приложении
Google блокирует OAuth 2.0 вход внутри встроенного WebView (`disallowed_useragent`). В нативном APK:
- Кнопка входа пытается открыть системный браузер через `@capacitor/browser`.
- Для **бесплатной бесшовной синхронизации в APK** проще всего использовать **GitHub Sync 2.0** (приватный репозиторий + Personal Access Token) либо **WebDAV / Cloudflare Worker / локальный ПК**.
- Для полноценного Google OAuth именно внутри Android APK потребуется создать отдельный OAuth client типа *Android* (с SHA-1 подписью APK) в Google Cloud Console — веб-версия на GitHub Pages продолжает работать с существующим *Web application* Client ID без изменений.

## Локальная сборка (при желании)

Требуются Node.js 22+, Java 21 и Android SDK (API 35):

```bash
cd clients/android
npm install
npm run cap:prepare
cd android && ./gradlew assembleDebug
```

Готовый файл: `clients/android/android/app/build/outputs/apk/debug/app-debug.apk`.
