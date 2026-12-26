<div align="center">

# Obsidian RS

**Markdown-заметки в стиле Obsidian + Notion и умный календарь занятости друзей — на ПК и телефоне, оффлайн или в облаке без своего сервера.**

[![Rust](https://img.shields.io/badge/Rust-Axum%20%2B%20Tokio-orange?logo=rust)](Cargo.toml)
[![PWA](https://img.shields.io/badge/PWA-Offline%20First-7c3aed)](web/manifest.json)
[![Sync](https://img.shields.io/badge/Sync-Google%20Drive%20%7C%20GitHub%20%7C%20Git-22c55e)](docs/GOOGLE_DRIVE_SETUP.md)
[![Tunnel](https://img.shields.io/badge/Share-Cloudflare%20Tunnel-f59e0b)](docs/USER_GUIDE.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

</div>

---

**Obsidian RS** объединяет совместимые `.md`-заметки с графом связей, Notion-редактор с Канбаном и планировщик времени, который понимает рабочие смены ваших друзей (`2/2`, `5/2`, `1/3`, ночные смены, подработки и разные часовые пояса) и помогает находить общие свободные окна для встреч.

Приложение работает в **двух режимах** — выбирайте удобный:
1. **Облачный Serverless PWA (без ПК-сервера, 0 ₽):** размещаете папку `web/` на **GitHub Pages** или **Cloudflare Pages**, а данные синхронизируются в ваш **Google Диск** (папка `ObsidianRS`) или приватный GitHub-репозиторий. Работает и при полностью выключенном компьютере.
2. **Локальный Rust-сервер (`obsidian-rs`):** один бинарный файл со встроенным фронтендом, живым наблюдением за файлами `.md`, локальной историей версий, корзиной и публикацией календаря друзьям через **Cloudflare Tunnel**.

---

## Возможности

### Заметки, Notion-блоки и База знаний
- **Obsidian-совместимые `.md` файлы:** папки, YAML frontmatter, двусторонние `[[ссылки]]` (с переписыванием при переименовании), обратные ссылки, трансклюзия `![[Заметка]]`, `#теги`, callouts `> [!tip]`, шаблоны `Templates/` и ежедневные заметки `Daily/YYYY-MM-DD.md`.
- **4 режима редактора:** `Блоки` (как в Notion: Slash-меню `/`, drag-and-drop блоков, 2-колоночные блоки `:::columns`, спойлеры `<details>`, таблицы) | `MD` | `Сплит` | `Чтение`.
- **Графы связей:** интерактивный глобальный canvas-граф и мини-граф текущей заметки прямо в правой панели инспектора.
- **База заметок и Канбан (`Ctrl+4`):** табличное представление с произвольными YAML-свойствами (`+ Свойство`), сортировкой, сохранёнными видами, экспортом `CSV` и drag-and-drop Канбан-доской.
- **Быстрый поиск и фокус:** инвертированный полнотекстовый индекс в браузере (`RU`/`EN`, префиксы, `tag:`, `folder:`, `<mark>`-подсветка), режим **Zen (`Alt+Z`)** и модалка горячих клавиш.
- **Безопасность и богатый контент:** корзина удалённых заметок, история версий со сравнением изменений (`Diff`), **голосовые заметки** (`MediaRecorder` + `<audio controls>`), **оффлайн-формулы (`$...$`, `$$...$$`, `/math`)** и **векторные диаграммы (`mermaid`: `flowchart`, `pie`, `sequenceDiagram`)** без CDN, экспорт одной заметки в `.md`, печать/PDF и оффлайн-очередь медиафайлов (`assets/`) в `IndexedDB`.

### Календарь друзей и личное планирование
- **Реальный календарь по датам (`Месяц` / `Неделя`)** и панель **«Сегодня планируется»** с живыми чеклистами и быстрым добавлением задач прямо в `Daily/YYYY-MM-DD.md`.
- **Повторяющиеся события (`daily`, `weekly`, `weekdays`, `monthly`, `yearly` + `until`)**, **сводная недельная сетка `7×24`** и **фильтры по группам** (`Все`, `Я`, `Друзья`, `Коллеги`, `Семья`).
- **Интерактивная 24-часовая сетка дня:** клик или протяжка (**Drag-to-Select**) создаёт событие на нужный интервал с проверкой пересечений.
- **Сложные графики работы и несколько работ на человека:** `5/2`, `2/2` день/ночь (с корректным переходом через полночь), `1/3` сутки, подработка по субботам, обеденные перерывы и **часовые пояса друзей** (`UTC±X`).
- **Поиск общих свободных окон** + отгулы/отпуска в 1 клик + связка с заметками `People/Имя.md` + текстовая **Сводка дня** + браузерные напоминания за 15 мин + импорт/экспорт `.ics`.

### Доступ, синхронизация и приватность
- **Оффлайн-PWA (`Service Worker` + `IndexedDB`):** работает на телефоне и ПК даже без интернета; при конфликтах правок создаются конфликт-копии.
- **Опциональное E2EE-шифрование (`AES-256-GCM`):** шифрует `.md` заметки прямо в браузере (`PBKDF2-SHA256`) перед отправкой в Google Диск или GitHub (мастер-пароль живёт только в памяти вкладки).
- **Google Диск (OAuth `drive.file`):** доступ ограничен только папкой `ObsidianRS`, delta-синк по `md5Checksum`, таймер сессии с тихим обновлением (`prompt=none`), ссылка и **оффлайн QR-код** переноса настроек `#setup=...` на телефон (без токенов).
- **GitHub Sync 2.0 & Server Git:** атомарная синхронизация из PWA через Git Trees API (текст, бинарные медиа `assets/*` и безопасные удаления) или через `git` на ПК.
- **Cloudflare Tunnel (в режиме ПК-сервера):** режимы доступа `guest_calendar` (гости видят только расписание без заметок и контактов), `pin` и `open`, с проверкой прокси-заголовков (`CF-Connecting-IP`).
- **Опциональный шаблон [cloudflare-worker/](cloudflare-worker/README.md):** CORS-прокси для `.ics`, read-only снимок календаря и Telegram-дайджест.

---

## Архитектура

```mermaid
flowchart LR
    PWA["Браузер ПК / PWA Телефон\n(IndexedDB + Service Worker)"]
    Pages["GitHub Pages / Cloudflare Pages\n(только статика web/)"]
    GDrive["Google Диск\n(ObsidianRS/*.md + assets + friends)"]
    Rust["Локальный Rust-сервер\n(Axum + Tokio + VaultStore)"]
    CF["Cloudflare Tunnel\n(guest_calendar / PIN)"]

    Pages -. "Загружает UI (без ПК)" .-> PWA
    PWA <-- "OAuth drive.file (delta-синк)" --> GDrive
    PWA <-- "HTTP / SSE (локальный режим)" --> Rust
    CF <-- "HTTPS + access_guard" --> Rust
```

---

## Быстрый старт

### Вариант 1: Бесплатно без сервера на ПК (GitHub Pages / Cloudflare Pages + Google Диск)

1. В этом репозитории уже настроен автодеплой статики `web/` в GitHub Pages: [.github/workflows/deploy-pages.yml](.github/workflows/deploy-pages.yml).
2. Откройте **Settings → Pages → Source: GitHub Actions** в вашем форке/репозитории (или подключите папку `web` в Cloudflare Pages).
3. Настройте свой бесплатный OAuth Client ID по шагам из [docs/GOOGLE_DRIVE_SETUP.md](docs/GOOGLE_DRIVE_SETUP.md) (займёт ~3 минуты).
4. Откройте полученную HTTPS-ссылку на ПК и телефоне, подключите Google Диск во вкладке **Синхр** и установите сайт как PWA («На экран Домой»).

### Вариант 2: Локальный запуск на ПК (Rust-сервер + локальная папка `vault/`)

Запуск через [start.bat](start.bat) (Windows) или через Cargo:

```bash
cargo run --release --offline -- --open
```

#### Параметры командной строки и переменные окружения

| Флаг CLI | Переменная окружения | По умолчанию | Описание |
| --- | --- | --- | --- |
| `--vault <PATH>` | `OBSIDIAN_VAULT` | `./vault` | Путь к папке хранилища заметок |
| `--host <HOST>` | `OBSIDIAN_HOST` | `0.0.0.0` | Адрес привязки HTTP-сервера |
| `--port <PORT>` | `OBSIDIAN_PORT` | `3000` | Порт HTTP-сервера |
| `--open` | — | `false` | Открыть веб-приложение в браузере |
| `--dev-web` | `OBSIDIAN_DEV_WEB` | `false` | Читать `web/` с диска вместо встроенного бандла |
| `--tunnel` | `OBSIDIAN_TUNNEL` | `false` | Сразу поднять Cloudflare Quick Tunnel (`trycloudflare.com`) |
| `--share-mode <MODE>` | `OBSIDIAN_SHARE_MODE` | `guest_calendar` | Режим внешнего доступа: `guest_calendar`, `pin`, `open` |
| `--pin <PIN>` | `OBSIDIAN_PIN` | — | Задать PIN-код владельца |

---

## Структура проекта

```text
├── src/                    # Серверное ядро на Rust (Axum, Tokio, парсер, календарь, tunnel)
├── web/                    # Единый PWA-фронтенд (GitHub Pages, Rust-сервер и Capacitor Android)
├── clients/android/        # Android-клиент (.apk) на Capacitor поверх общей папки web/
├── cloudflare-worker/      # Опциональный шаблон Cloudflare Worker (.ics CORS-прокси, Telegram-дайджест)
├── docs/                   # Техническая и пользовательская документация
├── .github/workflows/      # Автодеплой PWA на GitHub Pages
├── Cargo.toml              # Зависимости и конфигурация сборки Rust
└── build.rs                # Пересборка rust-embed при изменении web/
```

> Примечание: ваша личная папка `vault/` добавлена в [.gitignore](.gitignore) и **не попадает** в публичный репозиторий — при первом запуске приложение само создаст стартовые заметки и профиль.

---

## Документация

- [docs/GOOGLE_DRIVE_SETUP.md](docs/GOOGLE_DRIVE_SETUP.md) — запуск без хостинга на ПК через GitHub Pages / Cloudflare Pages + Google Диск.
- [docs/USER_GUIDE.md](docs/USER_GUIDE.md) — руководство пользователя (редактор, база, календарь, телефон, туннель).
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — архитектура модулей Rust, схема хранения, PWA и модель безопасности.
- [docs/API.md](docs/API.md) — полный справочник HTTP REST и SSE эндпоинтов.
- [CHANGELOG.md](CHANGELOG.md) — история версий и изменений.
- [ROADMAP.md](ROADMAP.md) — план дальнейшего развития.

---

## Разработка и проверка

```powershell
# Проверка синтаксиса JavaScript (PWA + Service Worker)
Get-ChildItem web\js\*.js, web\sw.js | ForEach-Object { node --check $_.FullName }

# Юнит-тесты и сквозные HTTP-тесты Rust
cargo test --offline

# Релизная сборка единого бинарника
cargo build --release --offline
```

---

## Лицензия

Проект распространяется под лицензией [MIT](LICENSE).
