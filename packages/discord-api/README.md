# @repo/discord-api

A small client for the Discord REST API. For code that wants to send a message or change a role without running a whole bot.

## What you can import

| Import | What it gives you |
|---|---|
| `@repo/discord-api` | `DiscordApi` (members, roles, servers), `sendDiscordDirectMessage`, `sendDiscordChannelMessage`, `editDiscordChannelMessage`, and errors like `DiscordMemberNotFoundError` |

## Settings

| Variable | What it is |
|---|---|
| `DISCORD_BOT_TOKEN` | The token of the Discord bot (secret) |

## Who uses it

`rest-api`, `web-admin`, `web-streamwizard` and `@repo/alerting`. The bot itself is [`apps/discord-bot`](../../apps/discord-bot).
