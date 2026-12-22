# @repo/telegram-api

Sends messages to a Telegram chat.

## What you can import

| Import | What it gives you |
|---|---|
| `@repo/telegram-api` | `sendTelegramMessage`, `escapeTelegramHtml` (always use it on text you did not write yourself) and `TelegramRateLimitError` |

## Settings

| Variable | What it is |
|---|---|
| `TELEGRAM_BOT_TOKEN` | The token of the Telegram bot (secret) |
| `TELEGRAM_CHAT_ID` | The chat to send to |

## Who uses it

`web-admin` and `@repo/alerting`.
