# Опциональный Cloudflare Worker для Obsidian RS

Этот шаблон не требуется для базовой работы PWA или локального Rust-сервера. Он пригодится в **облачном режиме (GitHub Pages / Cloudflare Pages + Google Диск)** на бесплатном тарифе Cloudflare Workers, если нужны:

1. **Проксирование внешних `.ics` календарей** (`GET /ics-proxy?url=...`) с обходом CORS в браузере (поддерживает `https://` и `webcal://`, защищён от SSRF на локальные IP).
2. **Публичный read-only снимок календаря для друзей** (`PUT /calendar/snapshot` → `GET /calendar/guest`) — автоматически очищает контакты, `note_path`, `ics_urls` и приватные заметки событий.
3. **Утренний дайджест в Telegram** (`POST /telegram/digest` и Cron Trigger `scheduled()`).

## Развёртывание (Wrangler CLI)

```bash
cd cloudflare-worker
npx wrangler deploy
npx wrangler secret put ACCESS_KEY
```

Для Telegram-дайджеста и гостевого снимка дополнительно создайте KV-пространство:

```bash
npx wrangler kv namespace create CAL_KV
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID
```

Раскомментируйте `[[kv_namespaces]]` и `[triggers]` в [wrangler.toml](wrangler.toml) и повторите `npx wrangler deploy`.

## Проверка

- `GET https://<your-worker>.workers.dev/health` → `{"ok":true,"service":"obsidian-rs-worker"}`
- `GET https://<your-worker>.workers.dev/ics-proxy?key=<ACCESS_KEY>&url=https://...` → текст iCalendar с CORS-заголовками.
