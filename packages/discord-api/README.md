# @repo/discord-api

A small client for the Discord REST API. For code that wants to send a message or change a role without running a whole bot.

## What you can import

| Import | What it gives you |
|---|---|
| `@repo/discord-api` | Everything that talks to Discord, and the types that go with it |
| `@repo/discord-api/bot-user` | `botUserIdIn`: the bot's own user id, read from its token |
| `@repo/discord-api/mentions` | `breakMentions`: text in which nothing pings |
| `@repo/discord-api/permissions` | `DiscordPermission` (Discord's permission bits), `hasPermission`, `combinePermissions` |
| `@repo/discord-api/role-rules` | `whyRoleNotAllowed`: may the bot hand this role out? And `roleManager`, which works out what a member can do with roles |
| `@repo/discord-api/nonce` | `discordNonce`: the same nonce for the same message, so a retry within a few minutes does not post twice (server only) |

The mentions, permissions and role rules ask Discord nothing, so they also work in the browser.

### One server

`new DiscordApi({ guildId })` has:

- `members`: give and take a role, read role ids and permissions, ban, unban
- `guilds`: the server, its members, channels, roles and commands, make a channel or role, leave the server
- `events`: list, make, change and delete scheduled events
- `invites`: the invite links with how often each was used, and the server's own address

`readServerRoles({ guildId, actorUserId })` reads everything `whyRoleNotAllowed` asks for, except the roles the bot itself uses: those come from `listReservedRoleIds` in `@repo/supabase`. It throws when a part couldn't be read.

`createServerLeaver({ ownGuildId })` gives a function that takes the roles the bot gave off again, for at most 20 seconds, and then leaves the server. It never leaves our own server. The clean-up and the account deletions use it.

### One channel

- Messages: `sendDiscordChannelMessage`, `editDiscordChannelMessage` (never pings), `deleteDiscordChannelMessage`, `sendDiscordDirectMessage`, `executeDiscordWebhook`
- Threads: `createDiscordThread`, `createDiscordForumPost`, `deleteDiscordThread`. `forumNeedsTag` says whether a forum asks for a tag on every post
- The channel: `getDiscordChannel`, `renameDiscordChannel`, `getDiscordChannelMemberPermissions`, `createDiscordInvite`

A message is either text with embeds and buttons, or new-style: only components, with `DiscordMessageFlag.IsComponentsV2`. The types keep the two apart.

Discord leaves channels that the bot can't see out of `guilds.listChannels()`. A channel that isn't in the list may still be there: `getDiscordChannel` tells a deleted channel from a hidden one.

## When it fails

Every call with the bot's token throws a `DiscordApiError`. Its `kind` says what to do:

| `kind` | What it means | Error |
|---|---|---|
| `gone` | Discord doesn't know it (any more) | `DiscordNotFoundError`, or the one that says what: `DiscordUnknownChannelError`, `DiscordUnknownMessageError`, `DiscordUnknownGuildError`, `DiscordUnknownEventError`, `DiscordMemberNotFoundError`, `DiscordRoleNotFoundError` |
| `not_allowed` | The bot misses a permission. Don't keep asking | `DiscordForbiddenError` |
| `slow_down` | A rate limit: wait `retryAfterSeconds` | `DiscordRateLimitError` |
| `refused` | Discord doesn't take this request, `code` says why | `DiscordRefusedError` |
| `unavailable` | No usable answer. It is never a "no", and a change may have gone through | `DiscordUnavailableError` |

`DiscordErrorCode` names the codes worth looking at. A read waits out a short rate limit by itself; a change is never sent again by itself.

Webhooks have their own errors (`DiscordWebhookGoneError`, `DiscordWebhookRefusedError`, `DiscordWebhookRequestError`), next to `DiscordRateLimitError`.

## Settings

| Variable | What it is |
|---|---|
| `DISCORD_BOT_TOKEN` | The token of the Discord bot (secret). `DiscordApi` can also be given a `botToken` |

## Who uses it

`rest-api`, `web-admin`, `web-streamwizard`, `workflow-engine`, `@repo/alerting`, `@repo/discord-message` and `@repo/ui`. The bot itself, [`apps/discord-bot`](../../apps/discord-bot), talks to Discord through discord.js and uses this for the rules (roles, mentions, permissions) and the odd call without a client.
