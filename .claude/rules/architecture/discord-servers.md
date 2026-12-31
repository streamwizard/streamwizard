---
paths:
  - "apps/discord-bot/src/modules/**"
  - "apps/discord-bot/src/events/**"
  - "apps/discord-bot/src/http/**"
  - "apps/rest-api/src/modules/discord-servers/**"
  - "apps/workflow-engine/src/modules/steps/discord/**"
  - "apps/web-streamwizard/src/server/discord/**"
  - "apps/web-streamwizard/src/actions/discord/**"
  - "apps/web-streamwizard/src/components/discord/**"
  - "apps/web-streamwizard/src/lib/discord/**"
  - "apps/web-streamwizard/src/app/*/dashboard/discord/**"
  - "apps/web-admin/src/actions/discord/servers.ts"
  - "apps/web-admin/src/components/discord/servers/**"
  - "packages/discord-api/**"
  - "packages/discord-bot-client/**"
  - "packages/supabase/src/queries/discord/servers/**"
  - "supabase/migrations/*discord*"
---

# Discord servers

Part of the StreamWizard rulebook; Claude Code loads it automatically when working on matching files. The golden rules are in [ARCHITECTURE.md](../../../ARCHITECTURE.md); this page has the detail. What the feature is, its limits, its problem codes and how it's released are in [docs/discord-servers.md](../../../docs/discord-servers.md).

## Which server is this

- **Three kinds.** Our own (`DISCORD_GUILD_ID`, never a row in `discord_servers`), a streamer's (has a row), and any other: there nothing is saved and nothing is sent.
- **One place per app decides,** and everything asks it before it does something. Never compare a guild id or read `discord_servers` yourself.

  | App | Ask |
  |---|---|
  | discord-bot | `getServerAccess` / `readServerAccess`, then `mayStart(access, feature)` or `mayFinish(access)` (`modules/servers/access.ts`) |
  | web-streamwizard, a page | `requireDiscordServer(guildId)` (`server/discord/servers/page.ts`), in the page itself: a layout isn't asked again between two tabs |
  | web-streamwizard, an action | `discordServerAction(input, { schema, tag, failed }, run)` (`server/discord/servers/action.ts`) |
  | rest-api, workflow-engine | `getServerState` or `listActiveServers({ feature })` from `@repo/supabase/queries/discord/servers/servers` |
  | SQL | `active_discord_servers(p_feature)` |

- **"May start" and "must finish" are two questions.** Without a plan or access nothing new starts, but a live post still gets its end, a role still comes off and a ticket can still be closed.
- **Removing the bot and deleting the data work in every state,** also without an invite. They only check that the server is theirs.
- **A picture in a message is one of our themes, one Discord has, or a file in the media library of whoever has the server.** So people find every picture they uploaded on the Media page: a new kind of upload goes there too, through `uploadAsset`. `uploadedPictures` lists the ones in a message, also those in text blocks. `hasOnlyOwnPictures` checks them on the website, `mediaBaseOf` in the bot.
- **Chat commands (`modules/chat-commands/`) run through `@repo/commands`,** like in Twitch chat. What a command does or who may use it is decided there, never in a bot. Whether somebody has to connect Twitch first comes from the command itself (`needsLink`), so nothing extra is saved for it. In Discord they only work with `/`, never with `!`: Discord reviews bots that read messages, and commands aren't a good enough reason. So one without a `/` (`slashCommands` says why) doesn't work there, and aliases are for Twitch chat only. Every answer goes out with `allowedMentions: { parse: [] }`.
- **The viewer queue in Discord (`modules/queue/`) keeps nothing in memory.** The card with the Join button is one row per server in `discord_queue_cards`. Every change of a queue, on either platform, touches `viewer_queues.updated_at`, and `claim_discord_queue_cards` gives the cards that show an older one, each at most every 10 seconds. The bot reads `updated_at` before it reads the list, so a change while it draws is for the next time. `claim_discord_queue_turns` gives everybody whose turn it is once. The card is a switch of its own: its buttons work without `/join`, and ask who may join the way `/join` does.
- **A table with a member's Discord id gets a line in `MEMBER_DATA`** (`packages/supabase/src/queries/discord/member-data.ts`) in the same PR: what `/privacy` calls it, if `/privacy delete` deletes it, and what happens when somebody leaves. "Deleted" means `delete_discord_member_activity()` or `forget_departed_discord_members()` does it, so change those too. A test compares them.
- **Code for our own server stays apart.** Its tables, commands and jobs skip streamers' servers, and the jobs for streamers skip `DISCORD_GUILD_ID`.

## Couldn't ask is never no

- Discord, Twitch or the database not answering means: change nothing, try again later. It never takes a role away, ends a post, clears a setting or removes a server.
- In `@repo/discord-api` only the kinds `gone`, `not_allowed` and `refused` are an answer. `slow_down` and `unavailable` are not.
- Discord leaves channels the bot can't see out of its list. A saved channel that isn't in the list is "hidden or deleted": show that, keep the setting, and ask `getDiscordChannel` when you need to know which.
- The bot was removed only when Discord's own answer says so, not when a server is missing for a moment.

## Between the apps

- **Work goes through the database:** a row with a state, and a short job that picks it up. The bot is called directly only when somebody is waiting for it, through `@repo/discord-bot-client`. A call that fails never undoes a save.
- **A dashboard button that sends or makes something in Discord counts first:** `countSend(guildId)` (`server/discord/servers/send-limit.ts`), 30 per 10 minutes per server for all buttons together. Taking something away never counts.
- **Save, then tell the bot.** In web-streamwizard `saveDiscordSettings` does both. The bot forgets what it knew, or reads it again within a minute.
- **What the dashboard shows from Discord is live.** The bot calls `serverChanged(guildId)` (`modules/servers/dashboard-signal.ts`) for a change the dashboard shows. `<LiveServer>` in the layout of a server then has the page drawn again with fresh lists, and the workflow builder does the same with `useLiveChoices`. So a page needs nothing of its own, and typed text has to survive that: use `useSettingsForm`. The message only names the server; what an account may see is checked when it asks.
- **Updating a message or a ticket panel posts a new one and then deletes the old one** (`postDesign`), so Discord never writes "(edited)" under it. When the new one doesn't get through whole, the old one stays as it was. A message that servers follow is edited instead when it can be (`readFollowers`): Discord deletes their copy with the old one.
- **Publishing to followers comes last and never fails a post:** `publishToFollowers()` after the row says it was sent, for what they don't have yet. An edit gets there by itself
- **A retry never posts twice:** claim the row first, and send with `discordNonce`. Discord only remembers a nonce for a few minutes, so after 3 minutes rest-api first looks for the post in its channel (`find-message.ts`).
- **Jobs in rest-api share one pace:** `takeTurn` (`discord-pace.ts`), or `inTurn` for `eachApart`, before a request to Discord. Giving and taking roles has its own pace per server.

## Roles

- **Check a role with `whyRoleNotAllowed` when it's saved and again when it's given.** `readServerRoles` reads what it needs from Discord, `listReservedRoleIds` gives the roles that open something in the bot. Pass whoever picks the role as `actor`: nobody gives out a role through the bot that they couldn't give themselves.
- **An id from the browser is checked against the server before it's saved:** `checkPostChannel`, `checkChannel`, `checkRole` and `checkRoleToGive` (`server/discord/servers/checked-ids.ts` in web-streamwizard).
- **Write a mark with `markRoleChanges` before every role change** in a streamer's server, so the bot knows its own changes when Discord reports them. In the bot, `changeRole` (`modules/roles/change-role.ts`) checks, marks and changes: use that.
- A role we gave has a row in `discord_role_grants`. Nothing gives or takes a role from Twitch, a reward or a workflow outside that table.

- **A role that anybody gets by coming in goes through `checkNewcomerRole`** (`server/discord/welcome/newcomer-role.ts` in web-streamwizard) and `whyNotForEverybody` in the bot.

## Which invite link somebody used

- **Ask `inviteCodeOf` (`modules/invites/member-link.ts`), and never guess.** Null means that nobody knows: do what you would do without a link.
- **Wait for it only when something in that server uses it.** Working it out takes seconds, and every other server gets its join message right away.

## Text and pings

- **Text from Twitch, a viewer or a member goes through `breakMentions`,** and every message says who it may ping (`allowed_mentions`). Only the ping the streamer picked goes out.

## Problems

- What a streamer can fix is a row in `discord_server_problems`, not a Sentry report: feature, code, and one sentence with what to do. `reportProblem` and `clearProblems` (`queries/discord/servers/problems`). Clear it as soon as it works.
- A new code gets a line in the tables of `docs/discord-servers.md`.

## The rules and the role

- **The rules are stored as a message, but they are only on the Rules page.** Messages doesn't list them (`loadMessageList`) and says that they count for the plan.
- **Nobody may get stuck without a role.** `join_role_after_rules` only counts while there is a rules message (`waitsForRules`), and it is only on after the bot confirmed that its button is in Discord. Whatever takes that message out of Discord first calls `giveRoleWithout` (`server/discord/welcome/rules.ts` in web-streamwizard).
- The button isn't in the saved message: the bot adds it when it posts (`modules/welcome/agree.ts`).

## Numbers about a server

- **Totals never have a member in them.** The `discord_analytics_*` tables never get a member id, a name or a text.
- **Per member is `discord_daily_activity` and nothing else:** messages, reactions and voice per day, only where `analytics_members_enabled` is on. Never add a channel, an hour or a text to it, and don't save names. A new number per member needs a new privacy text and a new notice for the members first (`lib/discord/analytics/member-notice.ts`).
- **Only `startDiscordMembers` turns that switch on,** because it tells the members first. Don't add it to `DISCORD_FEATURES`.
- **Today is live.** After a save the bot calls `tellDashboard`; the page listens with `useServerMessages` and asks a server action again. The message never has numbers in it.
- **Time that was read back is `read_seconds`, never `counted_seconds`** (`discord_analytics_hours` and `_days`). Only messages, reactions and what goes with them are known then: divide voice and members by `counted_seconds` only, and say from when they count (`sinceIn`).
- **`where.ts` in the bot and `server/discord/analytics/channels.ts` in web-streamwizard decide the same thing:** whether a channel is private. Change both together.

## Adding a feature

1. A switch in `discord_server_settings` and `DISCORD_SERVER_SWITCHES`. A number that can grow gets a column in `discord_plan_limits` and a trigger that holds it.
2. In the bot: a folder in `src/modules/` that describes itself as a `BotFeature`, with one line in `modules/features.ts`. An event listener asks `access.ts` itself.
3. On the dashboard: a line in `DISCORD_FEATURES` with the page it is on. A module is one job of the streamer, like welcoming somebody. A feature is a part of the module it is set up together with: a page of its own (`PartPage`), and a line in `parts` of that module in `DISCORD_MODULES` (`lib/discord/pages.ts`). A module with parts has no page itself. Only a job of its own is a new module. Sharing the same data or code is no reason to share one. Only what works from start to finish is on the list. How busy the server is has no line there: it is on the overview itself, with its own actions (`actions/discord/analytics.ts`).
4. A new permission goes in `BOT_PERMISSIONS` (`lib/discord/permissions.ts`), with what needs it. The bot asks for Administrator, but a server can have it without, so say what is missing there. Nobody gets more through the bot than they have themselves: what the account that added the bot can't see or do, the dashboard doesn't show or do for it.
5. A new table with a guild id hangs on `discord_servers` with `ON DELETE CASCADE`. One with a Discord id is covered by the account deletion and "Download my data", and one that grows gets a period ([privacy runbook](../../../docs/compliance-workflows.md)).
