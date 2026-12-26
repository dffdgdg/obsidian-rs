# Журнал изменений (Changelog)

Все значимые изменения проекта **Obsidian RS** фиксируются в этом файле.
Формат основан на принципах [Keep a Changelog](https://keepachangelog.com/ru/1.1.0/).

---

## [0.7.0] — 2026-12-26

### Добавлено
- **Оффлайн QR-код переноса настроек Google Диска (`web/js/qr.js`)**:
  - Встроенный генератор SVG QR-кодов без внешних зависимостей (ISO/IEC 18004 Byte-mode, ECC-L, версии 1–15 до 523 байт).
  - Кнопка `QR` в карточке Google Диска показывает готовый код для ссылки `#setup=...` (переносит только `Client ID` и имя папки, без OAuth-токенов).
- **Оффлайн-формулы и диаграммы без CDN (`web/js/rich.js`)**:
  - Математический рендерер LaTeX-lite (`$...$`, `$$...$$`, ```` ```math ```` / `/math`): дроби `\frac`, корни `\sqrt`, степени/индексы, матрицы `pmatrix`/`bmatrix`/`cases`, греческие буквы и операторы (цены вида `$100` не ломает).
  - Векторные SVG-диаграммы Mermaid-lite (```` ```mermaid ```` / `/diagram`): `flowchart`/`graph` (`TD`/`LR`/`RL`), `pie` и `sequenceDiagram` с поддержкой тёмной/светлой темы.
  - Интегрировано в режим `Чтение`, `Сплит` и блочный редактор Notion (клик по превью открывает исходный код).
- **Связка с Cloudflare Worker и браузерный `.ics`-парсер** — [`web/js/sync.js`](web/js/sync.js), [`web/js/calendar.js`](web/js/calendar.js):
  - Карточка `Cloudflare Worker (опционально)` во вкладке `Синхр`: сохранение URL/`ACCESS_KEY`, проверка `/health`, публикация read-only снимка `/calendar/snapshot` и отправка Telegram-дайджеста `/telegram/digest`.
  - Полноценный клиентский парсер и экспорт `.ics` для облачного (Serverless) режима: при наличии URL Worker'а внешние `.ics` подписки автоматически скачиваются через `/ics-proxy` (в обход CORS).
- **Таймер Google OAuth-сессии и тихое обновление (`prompt=none`)** — [`web/js/gdrive.js`](web/js/gdrive.js):
  - Отображение оставшегося времени токена и кнопка `Обновить вход` с автоматическим фоллбэком на интерактивный вход при `interaction_required` / `login_required`.
- **Экспорт одной заметки (`.md`) и стили печати (`@media print`)** — [`web/js/editor.js`](web/js/editor.js), [`web/styles.css`](web/styles.css):
  - Кнопки скачивания `.md` и печати/PDF в тулбаре редактора.

### Изменено
- Обновлена версия кэша Service Worker в `web/sw.js` до `obsidian-rs-shell-v11` (добавлены `./js/qr.js` и `./js/rich.js`).

---

## [0.6.0] — 2026-12-26

### Добавлено
- **Повторяющиеся события календаря (`CalendarEvent.recurrence`)** — [`src/models/calendar.rs`](src/models/calendar.rs), [`src/calendar/engine.rs`](src/calendar/engine.rs), [`web/js/calendar.js`](web/js/calendar.js), [`web/index.html`](web/index.html):
  - Поддержка частот `daily`, `weekly`, `weekdays` (Пн–Пт), `monthly` (с корректным прижатием 31-го числа к концу февраля/месяца) и `yearly`, плюс опциональная дата окончания `until`.
  - Единая логика на Rust-бэкенде (тест `test_recurring_calendar_events`) и в оффлайн-движке PWA, бейдж повтора в повестке дня и профиле человека, учёт в браузерных напоминаниях.
- **Сводная недельная сетка 7×24 и фильтры по группам** — [`web/js/calendar.js`](web/js/calendar.js), [`web/styles.css`](web/styles.css):
  - Переключатель `День | 7 дней` над почасовой сеткой (тепловая карта занятости всех участников с автопрокруткой к `08:00`, всплывающей сводкой свободных/занятых и кликом по свободной ячейке для быстрого создания события).
  - Фильтры-пилюли по группам (`Все`, `Я`, `Друзья`, `Коллеги`, `Семья` и пользовательские группы).
- **Голосовые заметки (`MediaRecorder`) и аудиоплееры** — [`web/js/editor.js`](web/js/editor.js), [`web/js/markdown.js`](web/js/markdown.js), [`web/js/blocks.js`](web/js/blocks.js), [`web/js/gdrive.js`](web/js/gdrive.js):
  - Кнопка записи с микрофона прямо в тулбаре редактора (с таймером), сохранение через общую очередь `pendingAttachments` (оффлайн-PWA + Google Диск / GitHub / локальный `/api/attachments`).
  - Автоматический рендеринг `<audio controls>` для `.webm`, `.ogg`, `.m4a`, `.mp3`, `.wav` в режиме чтения и блоках Notion; расширена загрузка `assets/` в Google Диске до 10 МБ.
- **GitHub Sync 2.0 (атомарный через Git Trees API)** — [`web/js/sync.js`](web/js/sync.js):
  - `pushToGitHub()` создаёт один атомарный коммит (заметки `.md`, профили `.obsidian-rust/friends/*.json`, бинарные медиа `assets/*` через `POST /git/blobs` и безопасные удаления ранее синхронизированных файлов).
  - `pullFromGitHub()` дополнительно скачивает медиафайлы `assets/*` (до 10 МБ) в `IndexedDB` (`mediaCache`).
- **Ссылка переноса настроек Google Диска для телефона (`#setup=...`)** — [`web/js/gdrive.js`](web/js/gdrive.js), [`web/js/app.js`](web/js/app.js):
  - Кнопка `Ссылка для телефона` упаковывает только публичный `Client ID` и имя папки (без OAuth-токенов) в `#setup=<base64url>` и автоматически применяет их при открытии на другом устройстве.
- **Опциональный шаблон Cloudflare Worker (`cloudflare-worker/`)** — [`cloudflare-worker/worker.js`](cloudflare-worker/worker.js), [`cloudflare-worker/wrangler.toml`](cloudflare-worker/wrangler.toml), [`cloudflare-worker/README.md`](cloudflare-worker/README.md):
  - Прокси внешних `.ics` с обходом CORS и защитой от SSRF, read-only гостевой снимок календаря и Cron-дайджест в Telegram (полностью опционален).

### Изменено
- Обновлена версия кэша Service Worker в `web/sw.js` до `obsidian-rs-shell-v10`.

---

## [0.5.1] — 2026-12-26

### Исправлено
- **Мобильная вёрстка (`<= 860px`)** — [`web/styles.css`](web/styles.css), [`web/js/calendar.js`](web/js/calendar.js):
  - Исправлен критический баг `.app-shell` (добавлен `flex-direction: column` и `flex: 1 1 0%; height: auto` для `.workspace`), из-за которого нижняя панель `.mobile-bottom-nav` превращалась в вертикальную колонку справа и сжимала редактор.
  - Перевёрстан `.editor-toolbar` (без наложения заголовка на кнопки; в Notion-режиме на мобильном скрывается дубль `.note-path-wrap`), `.blk-gutter` показывается только у активного блока, добавлены safe-area отступы для iOS/Android PWA, адаптивные `.sync-grid`, `.kanban-board` (scroll-snap), `.month-grid`, `.view-header`, `.cal-subtabs`, `.toast-container` и модалки.
  - Позиция линии текущего времени `.tl-now-line` привязана к CSS-переменной `--tl-label-w` (`165px` на ПК, `112px` на телефоне).
- Обновлён кэш Service Worker в `web/sw.js` до `obsidian-rs-shell-v9`.

---

## [0.5.0] — 2026-12-26

### Добавлено
- **Синхронизация с Google Диском (Serverless / без ПК-сервера)** — [`web/js/gdrive.js`](web/js/gdrive.js):
  - OAuth 2.0 авторизация (область доступа `https://www.googleapis.com/auth/drive.file`, только к папке `ObsidianRS`).
  - Двусторонний delta-синк заметок `.md`, профилей друзей `.obsidian-rust/friends/*.json` и бинарных изображений `assets/*` (с кэшированием в `IndexedDB` и защитой конфликт-копиями).
  - Автоматический Pull при открытии и отложенный Auto-Sync через 3.5 сек после правок.
- **Автономный Serverless-режим PWA (`detectBackendMode`)** — [`web/js/sync.js`](web/js/sync.js), [`web/js/app.js`](web/js/app.js):
  - Автоматическое определение отсутствия Rust-бэкенда (для хостинга `web/` на Cloudflare Pages / GitHub Pages) без ошибок `404`.
  - Клиентское переименование с переписыванием `[[wikilinks]]`, локальная корзина (`local_trash` в `IndexedDB`), стартовые приветственные заметки `seedStarterServerlessData`, работа с относительными путями (`./`) для поддержки подкаталогов GitHub Pages.
- **Хранилище `IndexedDB` v3 (`mediaCache`, `kvMeta`)** — [`web/js/db.js`](web/js/db.js).
- **Деплой без ПК и документация**:
  - Workflow [deploy-pages.yml](.github/workflows/deploy-pages.yml) для публикации `web/` на GitHub Pages.
  - Инструкция [docs/GOOGLE_DRIVE_SETUP.md](docs/GOOGLE_DRIVE_SETUP.md) по настройке Google Drive + Pages/Cloudflare Pages.

### Изменено
- Обновлён `web/sw.js` до `obsidian-rs-shell-v8` (добавлен `/js/gdrive.js`, относительные пути `./` для subpath-хостинга).

---

## [0.4.0] — 2026-12-26

### Добавлено
- **Оффлайн-медиа и отложенная загрузка изображений** (`web/js/db.js`, `web/js/editor.js`, `web/js/sync.js`, `web/js/markdown.js`, `web/js/blocks.js`):
  - Обновлена схема `IndexedDB` (`obsidian_rs_db` v2) с таблицей `pendingAttachments`.
  - При добавлении/вставке картинки оффлайн файл сохраняется локально как `assets/offline_*`, сразу рендерится в редакторе и просмотре, а при появлении связи загружается в `/api/attachments` с автоматической заменой путей в заметках.
- **Просмотр изменений (Diff) в истории версий** (`web/js/editor.js`, `web/index.html`, `web/styles.css`):
  - Кнопка `Сравнить` в инспекторе загружает снимок через `GET /api/notes/history?path=...&version_id=...` и открывает построчное сравнение (`+ добавлено` / `- удалено`) с откатом в 1 клик.
- **Вложенный Markdown внутри спойлеров `<details>` и Slash `/transclude`** (`web/js/markdown.js`, `web/js/blocks.js`):
  - Внутри спойлеров теперь полноценно рендерятся списки, интерактивные чеклисты (с точным сохранением номеров строк), блоки кода и выноски.
  - В Notion-режиме добавлена команда `/transclude` (`![[Заметка]]`) с живой встроенной карточкой предпросмотра.
- **Интерактивная протяжка (Drag-to-Select) по 24ч-таймлайну** (`web/js/calendar.js`):
  - Зажатие и протяжка по дорожке времени выделяет диапазон с шагом 30 минут и сразу открывает форму события с выбранным интервалом.
- **Подсказка пересечений при создании события** (`#ev-conflict-hint` в `web/js/calendar.js`):
  - Автоматически проверяет пересечения выбранного окна со сменами/событиями человека и объясняет действие отгула.
- **Браузерные напоминания и экспорт сводки дня** (`web/js/calendar.js`, `web/index.html`):
  - Кнопка `Напомнить` (за 15 минут до личного события или освобождения друга) через `Notification API` + toast.
  - Кнопка `Сводка` копирует текстовое расписание выбранного дня для отправки в мессенджер.
  - При создании заметки `People/Имя.md` в неё автоматически попадает перечень событий и отгулов из календаря.

### Изменено
- Обновлена версия кэша Service Worker в `web/sw.js` (`obsidian-rs-shell-v7`).

---

## [0.3.0] — 2026-12-26

### Добавлено
- **Локальный граф связей** в правой панели инспектора заметки (`#local-graph-canvas` в `web/js/graph.js` + `web/js/editor.js`): показывает текущую заметку, входящие/исходящие `[[ссылки]]`, недостающие заметки и `#теги` с переходом по клику, включая работу в оффлайн-режиме.
- **Встраивание заметок (Transclusion)** `![[Название заметки]]` в режиме чтения (`web/js/markdown.js`) с защитой от циклической вложенности и ссылкой на исходную заметку.
- **Двухколоночные блоки (`:::columns` / `:::col`)**: поддержка в Slash-меню (`/columns`), блочном редакторе Notion и Markdown-рендерере.
- **Кнопка копирования кода** (`Копировать`) в заголовках fenced-блоков кода и процентный индикатор прогресса чеклистов в нижней статусной строке (`#sb-tasks`).
- **Часовые пояса друзей (`Friend.tz_offset_minutes`)**: корректный пересчёт регулярных смен (`5/2`, `2/2`, `1/3`, ночные смены и переходы через полночь) из часового пояса друга в локальное время владельца (`src/calendar/engine.rs` + оффлайн-движок `web/js/calendar.js`).
- **Связка «Человек ↔ Заметка `People/Имя.md`»**: быстрый переход/создание карточки-заметки из модалки редактирования человека, списка людей и панели повестки дня.
- **Интерактивная 24-часовая сетка дня**: клик по любому часу на временной дорожке открывает создание события с уже выбранными человеком, датой и часовым интервалом.
- **Быстрое добавление задач дня**: форма `+ Быстрая задача в заметку дня...` в панели «Мои планы на этот день» записывает `- [ ] ...` прямо в `Daily/YYYY-MM-DD.md` (онлайн и через оффлайн-очередь).
- **Систематизированная документация**: добавлены `CHANGELOG.md`, `docs/ARCHITECTURE.md`, `docs/API.md`, `docs/USER_GUIDE.md`, переработаны `README.md` и `ROADMAP.md`.

### Изменено
- Обновлена версия кэша Service Worker в `web/sw.js` (`obsidian-rs-shell-v6`).
- Расширена палитра команд `Ctrl+K` (добавлен переход к «Базе заметок и Канбану»).

---

## [0.2.0] — 2026-12-26

### Добавлено
- **Cloudflare Tunnel и контроль доступа** (`src/tunnel.rs`, `src/api/tunnel.rs`, `src/api/mod.rs`):
  - Автопоиск `cloudflared`, запуск Quick Tunnel (`trycloudflare.com`) и named tunnel по токену, генерация SVG QR-кода, просмотр логов, CLI-флаги `--tunnel`, `--share-mode`, `--pin`.
  - Три режима внешнего доступа: `guest_calendar` (гостевой read-only календарь со скрытием заметок и приватных контактов), `pin` (полный доступ по PIN через `obs_session` cookie / Bearer-токен), `open`.
- **Безопасная корзина и история версий заметок** (`src/vault/store.rs`, `src/api/notes.rs`):
  - Удаление перемещает `.md` в `.obsidian-rust/trash/<id>.json` с возможностью восстановления и очистки.
  - Перед перезаписью сохраняется снимок в `.obsidian-rust/history/<hash>/<ts>.md` (до 15 дедуплицированных версий на заметку) с откатом из панели инспектора.
- **База заметок и Канбан-доска** (`web/js/database.js`): режимы «Таблица» и drag-and-drop «Канбан» поверх YAML frontmatter (`status`, `date`).
- **Перерывы на обед и фоновое обновление `.ics`**: поддержка обеденного окна в недельных работах (`web/js/calendar.js`), кнопка и эндпоинт `POST /api/calendar/refresh-ics`, фоновая задача обновления каждые 30 минут (`src/main.rs`).

### Исправлено
- Усилена проверка прокси-заголовков (`CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP`, `CF-Ray`) в `resolve_role`: проксированные запросы больше не получают локальные права `owner` даже при запуске внешнего туннеля без PIN.
- Адаптированы экстракторы `ConnectInfo<SocketAddr>` (`MaybeConnectInfo`) для `axum 0.8`.

---

## [0.1.0] — 2026-12-25

### Добавлено
- **Rust-ядро (`Axum` + `Tokio` + `rust-embed`)**: единый бинарник с локальным хранилищем `.md`-файлов, отслеживанием изменений (`notify`), SSE-уведомлениями (`/api/events`), переписыванием `[[wikilinks]]` при переименовании и Git-синхронизацией (`src/git_sync.rs`).
- **Редактор Notion + Obsidian** (`web/js/blocks.js`, `web/js/editor.js`, `web/js/markdown.js`): режимы `Блоки` / `MD` / `Сплит` / `Чтение`, Slash-команды `/`, drag-and-drop блоков, спойлеры, Callout, таблицы, чеклисты, глобальный граф связей (`web/js/graph.js`), палитра команд `Ctrl+K`.
- **Календарь занятости друзей и личных планов** (`src/calendar/engine.rs`, `src/calendar/ics.rs`, `web/js/calendar.js`): профили с несколькими работами (`5/2`, `2/2`, `1/3`, субботние подработки, ночные смены через полночь), личный календарь «Я», панель «Сегодня планируется» с задачами из `Daily/YYYY-MM-DD.md`, радар «Кто сейчас свободен», поиск общих свободных окон, импорт/экспорт `.ics`.
- **Оффлайн-PWA** (`web/sw.js`, `web/js/db.js`, `web/js/sync.js`): кэширование в `IndexedDB`, очередь изменений с conflict-копиями, прямая синхронизация с GitHub из браузера телефона.
