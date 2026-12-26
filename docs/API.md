# HTTP API Reference (Obsidian RS)

Базовый URL по умолчанию: `http://localhost:3000`.
Все JSON-эндпоинты под `/api/*` (кроме `/api/health` и `/api/auth/*`) проходят через middleware `access_guard`.

---

## 1. Здоровье, авторизация и события

| Метод | Путь | Доступ | Описание |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Все | Возвращает `"ok"` (`text/plain`). |
| `GET` | `/api/auth/session` | Все | Текущая роль и настройки доступа (`{ role, share_mode, tunnel_running, has_pin }`). |
| `POST` | `/api/auth/login` | Все | Body: `{ "pin": "..." }`. Устанавливает HttpOnly cookie `obs_session` и возвращает `{ ok, role, token }`. |
| `POST` | `/api/auth/logout` | Все | Сбрасывает cookie `obs_session`. |
| `GET` | `/api/events` | `owner`, `guest` | SSE-поток событий (`event: notes`, `event: friends`). |
| `GET` | `/api/info` | `owner` | Метаданные сервера, LAN URL, SVG QR-код и наличие `git`. |

---

## 2. Cloudflare Tunnel (`/api/tunnel/*`)

| Метод | Путь | Доступ | Описание |
| --- | --- | --- | --- |
| `GET` | `/api/tunnel/status` | `owner` | Статус `cloudflared`, публичный `public_url`, `qr_svg`, `share_mode`, `owner_pin`, последние логи. |
| `POST` | `/api/tunnel/start` | `owner` | Body: `{ share_mode, pin?, tunnel_token? }`. Запускает Quick Tunnel или named tunnel по токену. |
| `POST` | `/api/tunnel/stop` | `owner` | Останавливает процесс `cloudflared`. |
| `POST` | `/api/tunnel/access` | `owner` | Body: `{ share_mode, pin? }`. Обновляет режим доступа и перегенерирует секрет сессий. |

---

## 3. Заметки, поиск, граф, история и корзина

| Метод | Путь | Доступ | Описание |
| --- | --- | --- | --- |
| `GET` | `/api/tree` | `owner` | Иерархическое дерево файлов и папок Vault. |
| `GET` | `/api/notes` | `owner` | Список `NoteMeta` по всем `.md` заметкам. |
| `POST` | `/api/notes` | `owner` | Body: `{ path, content, base_hash? }`. Создаёт/обновляет заметку (при наличии старой версии сохраняет её в историю). |
| `GET` | `/api/notes/all` | `owner` | Все `NoteDocument` целиком (используется для оффлайн-кэша PWA и «Базы заметок»). |
| `GET` | `/api/notes/item?path=...` | `owner` | Один `NoteDocument` (контент, `backlinks`, `outgoing_links`, `meta`). |
| `DELETE` | `/api/notes/item?path=...` | `owner` | Перемещает заметку в `.obsidian-rust/trash/` (безопасное удаление). |
| `POST` | `/api/notes/rename` | `owner` | Body: `{ from, to, update_links? }`. Переименовывает заметку и при `update_links=true` обновляет `[[ссылки]]`. |
| `POST` | `/api/notes/daily` | `owner` | Body (опц.): `{ date? }`. Открывает или создаёт `Daily/YYYY-MM-DD.md`. |
| `GET` | `/api/notes/history?path=...&version_id=...` | `owner` | Список сохранённых версий (`{ versions }`) либо контент конкретной версии. |
| `POST` | `/api/notes/history/restore` | `owner` | Body: `{ path, version_id }`. Откатывает заметку к выбранной версии. |
| `GET` | `/api/trash` | `owner` | Список удалённых заметок в корзине (`TrashItem[]`). |
| `POST` | `/api/trash/restore` | `owner` | Body: `{ id }`. Восстанавливает заметку из корзины. |
| `POST` | `/api/trash/delete` | `owner` | Body: `{ id }`. Безвозвратно удаляет элемент из корзины. |
| `POST` | `/api/trash/empty` | `owner` | Очищает всю корзину. |
| `POST` | `/api/folders` | `owner` | Body: `{ path }`. Создаёт директорию в Vault. |
| `GET` | `/api/search?q=...&tag=...` | `owner` | Полнотекстовый поиск и фильтрация по тегу. |
| `GET` | `/api/graph?tags=true` | `owner` | Узлы и рёбра глобального графа связей (`GraphData`). |
| `GET` | `/api/tags` | `owner` | Список `#тегов` с количеством заметок (`TagCount[]`). |
| `POST` | `/api/sync` | `owner` | Пакетная оффлайн-синхронизация заметок (`SyncBatchRequest` → `applied`, `deleted`, `conflicts`). |
| `POST` | `/api/attachments` | `owner` | `multipart/form-data` загрузка файла в `assets/`. Возвращает `{ path, url }`. |
| `GET` | `/api/attachments/{*path}` | `owner` | Отдача вложения по относительному пути внутри Vault. |

---

## 4. Календарь, профили друзей и `.ics`

| Метод | Путь | Доступ | Описание |
| --- | --- | --- | --- |
| `GET` | `/api/friends` | `owner`, `guest` | Список профилей (`Friend[]`). Для `guest` скрываются `contact`, `note_path`, `ics_urls` и `events[].notes`. |
| `POST` | `/api/friends` | `owner` | Создаёт или полностью обновляет профиль `Friend` (включая `rules`, `events`, `tz_offset_minutes`, `note_path`). |
| `GET` | `/api/friends/{id}` | `owner` | Профиль одного человека по `id`. |
| `PUT` | `/api/friends/{id}` | `owner` | Обновление профиля с привязкой `id` из пути. |
| `DELETE` | `/api/friends/{id}` | `owner` | Удаление профиля человека. |
| `POST` | `/api/friends/{id}/events` | `owner` | Добавляет разовое или повторяющееся событие/отгул (`CalendarEvent`, опц. поле `recurrence: { freq: "daily"|"weekly"|"weekdays"|"monthly"|"yearly", interval?: 1, until?: "YYYY-MM-DD" }`). |
| `DELETE` | `/api/friends/{id}/events/{event_id}` | `owner` | Удаляет конкретное событие из профиля. |
| `GET` | `/api/calendar/now` | `owner`, `guest` | Статус каждого профиля «сейчас» и время до смены статуса. Для `guest` скрывается `note_path`. |
| `GET` | `/api/calendar/timeline?start_date=YYYY-MM-DD&days=N` | `owner`, `guest` | Развёрнутое расписание на `N` дней (`1..62`) с учётом часовых поясов, переходов через полночь и отгулов. |
| `POST` | `/api/calendar/mutual` | `owner`, `guest` | Body: `{ friend_ids, start_date, end_date, min_duration_minutes, window_start, window_end }`. Поиск общих свободных окон. |
| `POST` | `/api/calendar/import-ics` | `owner` | Импорт событий из текста или URL `.ics` в профиль (`ics_content` или `ics_url`). |
| `POST` | `/api/calendar/refresh-ics` | `owner` | Ручное обновление всех сохранённых `.ics`-подписок. |
| `GET` | `/api/calendar/export-ics/{id}` | `owner`, `guest` | Скачивание сгенерированного `.ics` календаря для профиля `id`. |

---

## 5. Git-синхронизация (`/api/git/*`)

| Метод | Путь | Доступ | Описание |
| --- | --- | --- | --- |
| `GET` | `/api/git/status` | `owner` | Статус Git-репозитория, ветка, remote, список незакоммиченных изменений. |
| `POST` | `/api/git/init` | `owner` | Инициализирует Git-репозиторий в корне Vault и при необходимости задаёт `origin`. |
| `POST` | `/api/git/sync` | `owner` | Выполняет `add` + `commit` + `pull --rebase` + `push` и пересканирует Vault/календарь. |
