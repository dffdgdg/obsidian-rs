# Архитектура Obsidian RS

Документ описывает устройство серверной части (Rust), клиентского PWA-приложения, формат хранения данных на диске и модель безопасности.

---

## 1. Общая схема системы

Приложение поставляется как **один исполняемый файл (`obsidian-rs`)**, в который через `rust-embed` и `build.rs` встроена вся папка `web/`. Для разработки фронтенда предусмотрен флаг `--dev-web`, читающий файлы напрямую с диска.

```text
┌─────────────────────────────┐         HTTP / SSE          ┌──────────────────────────────┐
│  Браузер ПК / PWA Телефон   │ ◄─────────────────────────► │   Rust HTTP Server (Axum)    │
│  web/ (HTML/CSS/Vanilla JS) │                             │                              │
│  - IndexedDB (obs_db)       │   Cloudflare Tunnel (HTTPS) │  - VaultStore (.md файлы)    │
│  - Service Worker (sw.js)   │ ◄────── cloudflared ──────► │  - FriendStore (.json)       │
│  - GitHub API (serverless)  │    (access_guard + PIN)     │  - TunnelManager + GitSync   │
└─────────────────────────────┘                             └──────────────────────────────┘
```

---

## 2. Модули серверной части (`src/`)

| Путь | Назначение |
| --- | --- |
| [`src/main.rs`](../src/main.rs) | CLI (`clap`), инициализация `VaultStore`/`FriendStore`/`TunnelManager`, фоновый file-watcher, периодическое обновление `.ics` подписок (каждые 30 мин), тест-сьют |
| [`src/state.rs`](../src/state.rs) | Общее состояние `AppState`: хранилища, туннель, канал SSE-событий, порт |
| [`src/api/mod.rs`](../src/api/mod.rs) | Роутер `Axum`, раздача встроенных PWA-ассетов, middleware `access_guard` |
| [`src/api/notes.rs`](../src/api/notes.rs) | Эндпоинты заметок, дерева, поиска, графа, оффлайн-синка, вложений, истории и корзины |
| [`src/api/calendar.rs`](../src/api/calendar.rs) | Эндпоинты профилей друзей, статусов «сейчас», таймлайна, поиска окон, `.ics` и редакции данных для гостей |
| [`src/api/tunnel.rs`](../src/api/tunnel.rs) | Определение роли запроса (`owner` / `guest` / `locked`), авторизация по PIN и управление Cloudflare Tunnel |
| [`src/api/git.rs`](../src/api/git.rs) | Информация о приложении (LAN IP + QR), статус/инициализация/синхронизация Git |
| [`src/vault/store.rs`](../src/vault/store.rs) | Асинхронный индекс заметок в памяти, сохранение `.md`, переписывание `[[wikilinks]]`, история версий и корзина |
| [`src/vault/parser.rs`](../src/vault/parser.rs) | Парсер YAML frontmatter, `[[ссылок]]`, `#тегов`, заголовков и чеклистов `- [ ]` |
| [`src/vault/watcher.rs`](../src/vault/watcher.rs) | Отслеживание внешних правок в папке Vault (`notify`) и обновление индекса |
| [`src/calendar/engine.rs`](../src/calendar/engine.rs) | Движок расчёта занятости: `Weekly` и `Cycle` правила, повторяющиеся события (`recurrence`), ночные смены через полночь, сдвиги по часовым поясам (`tz_offset_minutes`), приоритет отгулов (`Free`) |
| [`src/calendar/ics.rs`](../src/calendar/ics.rs) | Парсер и генератор iCalendar (`.ics`) |
| [`src/calendar/store.rs`](../src/calendar/store.rs) | Хранилище JSON-профилей друзей и личного профиля `me` |
| [`src/tunnel.rs`](../src/tunnel.rs) | Менеджер процесса `cloudflared`, извлечение URL `trycloudflare.com`, QR-код и PIN-токены |
| [`src/git_sync.rs`](../src/git_sync.rs) | Обёртка над `git` (`status`, `init`, `commit + pull --rebase + push`) |

---

## 3. Структура данных на диске (`vault/`)

```text
vault/
├── Добро пожаловать.md        # Обычные Obsidian-совместимые .md заметки
├── Daily/
│   └── 2026-12-26.md          # Ежедневные заметки (связаны с повесткой календаря)
├── People/
│   └── Алексей.md             # Заметки о людях (привязаны к профилям через note_path)
├── Templates/                 # Шаблоны заметок ({{date}})
├── assets/                    # Загруженные изображения и вложения
└── .obsidian-rust/
    ├── friends/*.json         # Профили друзей, работы/смены, события и профиль "me"
    ├── history/<hash24>/      # До 15 снимков прошлых версий каждой заметки
    └── trash/<id>.json        # Безопасная корзина удалённых заметок
```

---

## 4. Клиентская PWA-архитектура (`web/`)

- **`web/sw.js`**: кэширует shell-ресурсы (`obsidian-rs-shell-v12`, относительные `./` пути для корректной работы и в подкаталогах GitHub Pages) по стратегии network-first с откатом в кэш.
- **`web/js/qr.js`**: автономный генератор SVG QR-кодов (ISO/IEC 18004, Byte-mode, ECC-L, версии 1–15) для переноса `#setup=...` на телефон без CDN.
- **`web/js/rich.js`**: автономный рендерер формул LaTeX-lite (`$...$`, `$$...$$`) и SVG-диаграмм Mermaid-lite (`flowchart`/`graph`, `pie`, `sequenceDiagram`) без внешних зависимостей.
- **`web/js/crypto.js`**: опциональное сквозное шифрование заметок (`PBKDF2-SHA256` 150k + `AES-256-GCM`, формат `OBSIDIAN_RS_E2EE:v1:...`), интегрированное в Google Диск и GitHub Sync 2.0.
- **`web/js/search.js`**: клиентский инвертированный токен-индекс (RU/EN, префиксное совпадение, `tag:`, `folder:`, ранжирование и `<mark>`-подсветка).
- **`web/js/db.js`**: обёртка над `IndexedDB` (`obsidian_rs_db` v3) со stores: `notes`, `friends`, `pendingNotes`, `pendingFriends`, `pendingAttachments`, `mediaCache`, `kvMeta`.
- **`web/js/gdrive.js`**: интеграция Google Drive API v3 (OAuth 2.0 `drive.file`, корень `ObsidianRS`, delta-синк заметок/друзей/вложений и аудио `assets/*` до 10 МБ по `md5Checksum`, кэш в `mediaCache`, конфликт-копии, ссылка и QR-код `#setup=...` без токенов, таймер сессии и `prompt=none` refresh).
- **`web/js/sync.js`**:
  - `detectBackendMode()` автоматически переводит приложение в **Serverless-режим**, если `/api/health` недоступен (хостинг статики без ПК-сервера): локальная корзина, переименование со ссылками, клиентский `.ics`-парсер и календарь работают чисто в браузере + через Google Диск / GitHub.
  - **GitHub Sync 2.0**: атомарный Push через Git Trees API (`POST /git/blobs`, `POST /git/trees` с `base_tree`, `POST /git/commits`, `PATCH /git/refs/heads/...`) с безопасными удалениями; Pull подтягивает медиа `assets/*` в `mediaCache`.
  - При работе с ПК-сервером сначала выгружает `pendingAttachments` в `/api/attachments`, затем синхронизирует `pendingNotes`/`pendingFriends` через `POST /api/sync`.
  - Хранит настройки опционального Cloudflare Worker (`obs_worker_url`, `obs_worker_key`) для `.ics`-прокси, публикации гостевого снимка `/calendar/snapshot` и Telegram-дайджеста.
- **`web/js/editor.js` + `web/js/blocks.js` + `web/js/markdown.js`**: двусторонняя конвертация между Markdown (`.md`) и Notion-подобными блоками (`:::columns`, вложенный Markdown и чеклисты внутри `<details>`-спойлеров, таблицы, Callout, трансклюзия `![[Заметка]]`), запись голосовых заметок (`MediaRecorder`) и рендеринг `<audio controls>`.
- **`cloudflare-worker/`**: опциональный шаблон Cloudflare Worker (CORS-прокси `.ics`, read-only снимок календаря, Cron-дайджест Telegram), не требуемый для базовой работы приложения.

---

## 5. Модель безопасности и доступа (`access_guard`)

Функция `resolve_role` в [`src/api/tunnel.rs`](../src/api/tunnel.rs) определяет роль каждого входящего HTTP-запроса:

1. **Прямой локальный запрос (`127.0.0.1` / `::1`) без заголовков прокси** → `owner`.
2. **Валидный токен** (cookie `obs_session` или заголовок `Authorization: Bearer <token>`, полученный через `POST /api/auth/login`) → `owner`.
3. **Непроксированный запрос в локальной Wi-Fi сети** при остановленном туннеле и без PIN → `owner` (удобная работа с телефона дома).
4. **Проксированные запросы** (заголовки `CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP`, `CF-Ray`) или активный туннель подчиняются `share_mode`:
   - `guest_calendar` → роль `guest`: `access_guard` пропускает только read-only эндпоинты календаря (`/api/friends`, `/api/calendar/now`, `/api/calendar/timeline`, `/api/calendar/export-ics/*`, `/api/events`, `POST /api/calendar/mutual`), остальные API-запросы получают `403 guest_readonly`. В `list_friends` и `calendar_now` очищаются `contact`, `note_path`, `ics_urls` и `events[].notes`.
   - `pin` → роль `locked` (`401 unauthorized`), пока не выполнен вход по PIN.
   - `open` → роль `owner`.
