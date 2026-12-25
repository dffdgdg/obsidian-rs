# Запуск Obsidian RS бесплатно без хостинга на своём ПК (через Google Диск)

Эта схема позволяет пользоваться заметками, Notion-блоками, Базой/Канбаном и календарём друзей **на ПК и на телефоне при полностью выключенном компьютере и за 0 ₽**.

- **Интерфейс (`web/`)** бесплатно размещается на **Cloudflare Pages** или **GitHub Pages** (там нет ваших личных данных).
- **Ваши данные** (`*.md`, профили друзей `.obsidian-rust/friends/*.json`, картинки `assets/*`) хранятся только в вашем **Google Диске** (папка `ObsidianRS`) и оффлайн-кэше браузера (`IndexedDB`).

---

## Шаг 1. Опубликуйте папку `web/` (один из 2 способов)

### Вариант А — Cloudflare Pages (рекомендуется)
1. Зарегистрируйтесь на [dash.cloudflare.com](https://dash.cloudflare.com) (бесплатный план, карта не нужна).
2. Перейдите в **Workers & Pages → Create → Pages → Connect to Git** (или **Direct Upload** и просто перетащите папку `web/`).
3. В настройках сборки: Build command оставьте пустым, Build output directory укажите **`web`**.
4. Вы получите постоянный HTTPS-адрес вида `https://my-obsidian.pages.dev`.

### Вариант Б — GitHub Pages (автоматически)
1. Загрузите репозиторий на GitHub (включая уже готовый файл [deploy-pages.yml](../.github/workflows/deploy-pages.yml)).
2. В настройках репозитория: **Settings → Pages → Source: GitHub Actions**.
3. Сайт развернётся по адресу `https://<ваш-логин>.github.io/<репозиторий>/`.

---

## Шаг 2. Получите бесплатный Google OAuth Client ID (3 минуты)

Чтобы сайт мог сохранять файлы в ваш Google Диск прямо из браузера (с ограниченным доступом **`drive.file`** — только к своей папке `ObsidianRS`):

1. Откройте [Google Cloud Console](https://console.cloud.google.com/) и создайте любой проект (например, `ObsidianRS`).
2. Перейдите в **APIs & Services → Library**, найдите **Google Drive API** и нажмите **Enable**.
3. Перейдите в **APIs & Services → OAuth consent screen**:
   - Выберите **External → Create**.
   - Введите название приложения (например, `Obsidian RS Personal`) и ваш email.
   - На шаге **Test users** обязательно добавьте **ваш Gmail**, с которого будете заходить на ПК и телефоне! *(Иначе Google не пустит к непроверенному приложению.)*
4. Перейдите в **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Тип: **Web application**.
   - **Authorized JavaScript origins**: вставьте домен вашего сайта (без `/` на конце), например `https://my-obsidian.pages.dev` (или `https://<логин>.github.io`).
   - **Authorized redirect URIs**: вставьте точный URL сайта, который отображается во вкладке **Синхр → Как за 3 минуты получить бесплатный Client ID** в самом приложении (например, `https://my-obsidian.pages.dev/` или `https://<логин>.github.io/<репозиторий>/`).
5. Скопируйте полученный **Client ID** (`...apps.googleusercontent.com`).

---

## Шаг 3. Подключение на ПК и телефоне

1. Откройте свой сайт (`https://my-obsidian.pages.dev` или GitHub Pages) в Chrome/Edge на ПК.
2. Перейдите на вкладку **Синхр → Google Диск**, вставьте **Client ID**, нажмите **Сохранить** → **Войти через Google Диск**.
3. Разрешите доступ к созданию файлов для приложения — при первом входе приложение автоматически создаст папку `ObsidianRS` на вашем Google Диске и загрузит заметки.
4. Откройте ту же ссылку на телефоне (iOS Safari / Android Chrome), нажмите **«На экран Домой» / «Установить приложение»**, введите тот же **Client ID** и нажмите **Войти через Google Диск**.

> [!IMPORTANT]
> **Если появилась ошибка `Error 400: redirect_uri_mismatch`:**
> 1. В **Authorized JavaScript origins** адрес указывается **без** завершающего `/`: `http://localhost:3000` или `https://my-obsidian.pages.dev`.
> 2. В **Authorized redirect URIs** адрес должен совпадать **до символа (включая `/` в конце!)** с тем, что указано в ошибке в `redirect_uri=...` — например, **`http://localhost:3000/`** или **`https://my-obsidian.pages.dev/`**.
> 3. Сохраните изменения в Google Cloud Console и подождите ~1–2 минуты (обновление настроек Google не мгновенное).
> 4. Важно для телефона: Google OAuth разрешает `http://` **только для `localhost`**; на телефоне сайт должен открываться по **`https://`** (через Cloudflare Pages или GitHub Pages).

> [!TIP]
> **Оффлайн и автосинхронизация:** все правки сохраняются в `IndexedDB` мгновенно, даже без интернета. При наличии сети и активной сессии Google Диска правки отправляются автоматически через 3.5 секунды; если токен Google (~1 час) истёк, данные не пропадают — достаточно нажать **Войти через Google Диск**, и вся накопленная очередь синхронизируется с учётом конфликт-копий.
