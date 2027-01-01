# discord-bot

The StreamWizard Discord bot. In our own server it handles support tickets, voice channels, go-live posts, logs, and commands like `/clips` and `/rank`. Streamers who are invited can add it to their own server too, and switch on what they want there: [Discord bot in streamers' servers](../../docs/discord-servers.md). Built with [discord.js](https://discord.js.org) on [Bun](https://bun.sh).

## Internal structure

- `src/commands/`: one file per slash command. Each exports a default object satisfying `Command` (`data` + `execute`). Subfolders are supported: `commandHandler.ts` scans recursively, so group commands by category as the bot grows (e.g. `commands/moderation/ban.ts`).
- `src/events/`: one file per listener, grouped in a folder per feature (`events/server-log/`, `events/welcome/`, ...), so more than one file can listen to the same gateway event. Each exports a default object satisfying `BotEvent` (`name` + `execute`, optional `once`). `eventHandler.ts` wires them all up automatically, no manual registration in `index.ts`.
- `src/handlers/`: the loaders that scan `commands/` and `events/` and attach everything to the client.
- `src/lib/discord-client.ts`: the `Client` singleton and its gateway intents. Start minimal; add intents only when a feature needs them (each one may require re-approval for verified bots).
- `src/lib/env.ts`: zod-validated environment variables.
- `src/shutdown.ts`: stops every job. A new job that goes through all servers goes in its list.
- `src/lib/tickets/transcript/ticket-transcript.ts`: turns a Discord message into an archive row and reconciles a ticket channel against the archive (at close and at startup, inserting only what was missed; people's messages found then count as activity like live ones). Images up to 500 KB (max 20 per ticket) are copied to R2 when the `R2_*` vars and `NEXT_PUBLIC_CDN_URL` are set; other files keep metadata only. `src/lib/tickets/transcript/archive.ts` is the live side: every message in an open ticket channel is written as it arrives (`archive_ticket_message` RPC, which also stamps the ticket's `last_message_at` / `first_response_at` for people's messages), edits and pins update the row, deletes flag it with `deleted_at`. `src/lib/tickets/ticket-activity.ts` holds the cached open-ticket map both the archive and the server log check first. On close the opener gets a DM with the conversation as a text file (`dm_on_close`, text under Messages in web-admin; `src/lib/tickets/close/close-dm.ts`), and `/ticket transcript` hands the same file to the opener or staff.
- `src/lib/tickets/`: the ticket system. Shared pieces sit at the root; each flow has a folder: `panel/`, `open/`, `manage/` (claim and staff actions), `transcript/` (live archive, reconcile, text transcript), `automation/` (stale sweeper, working hours) and `close/` (close, close request, DM, rating). `config.ts` is the cached read of everything web-admin configures (settings, categories, products; dropped by `POST /cache/tickets`), `open/open.ts` the category picker and form, `close/close.ts` the single close path. `open/form.ts` builds a category's modal from its configured questions and reads the answers back by field id; `panel/panel.ts` posts the panel designed in web-admin (a `BuiltMessage`) with the Create Ticket controls from `panel/panel-rows.ts` underneath; `intro.ts` is the opening message plus the ticket card. `access.ts` holds the pure rules (who may open a ticket, who is staff on it, the channel's full permission set); `manage/actions.ts` the staff actions shared by `/ticket`, the intro buttons and the dashboard routes.
- `src/lib/tickets/automation/sweeper.ts`: the stale sweeper. Every 5 minutes, per server: open tickets nobody has written in for `stale_after_hours` get the reminder from Messages (the "closing soon" one when `auto_close_after_hours` is set), and tickets whose reminder has stood unanswered for `auto_close_after_hours` are closed as `inactivity` with the "automatic close" text as reason, opener DM included. Only a reminder that said so counts, and never sooner than it said (`stale_closes_at`): switched on later, a ticket gets a second reminder first. Both timers live on the Automation tab in web-admin and are off by default. The reminder is claimed with a conditional `UPDATE` on the `stale_warned_at` it read before anything is posted (and given back when Discord doesn't take the message), and `stale_closes_at` is saved once Discord has it, so a stop halfway means one more reminder and never a close without one. A close first saves the channel, then stops when somebody replied or closing was switched off by then, and goes through `finalizeTicketClose`, so a restart between ticks never repeats either; a person's message clears `stale_warned_at` inside `archive_ticket_message`. The decisions are pure (`sweep-rules.ts`) and tested against a fixed clock. Starts after the startup reconcile, stops on shutdown.
- `src/lib/tickets/close/close-request.ts`: who may end a ticket. `close_mode` (Automation tab) is `staff_only` (default), `request` or `either`. Under `request` the ticket card gets a Request close button and `/ticket close` from a non-staff participant becomes a request: the bot posts the Messages "close request" text with Accept and Keep-open buttons and pings the category's ping roles; staff answer in Discord or from the dashboard, and the sweeper lets an unanswered request lapse after `close_request_hours` (the ticket stays open). Under `either` the opener may close their own ticket outright. Every step is a conditional write on `close_requested_at`, so two clicks make one request. `automation/working-hours.ts` is the pure clock side of working hours (`working_hours` jsonb, parsed by `@repo/supabase/queries/tickets/hours`): a ticket opened outside them gets the "outside working hours" line under its opening message with a live `<t:…:R>` countdown to the next opening. No presence data is used.
- `src/lib/tickets/close/feedback.ts`: the opener's rating. The closing DM ends with the Messages "rating prompt" and five star buttons (`ticket:feedback:<ticketId>:<n>`) for categories with `feedback_enabled`; a click stores the rating with a conditional UPDATE (the opener, once), swaps the buttons for a thank-you and opens an optional comment form. Both arrive outside any guild, so `handleTicketInteraction` routes them before its guild-only handlers. Each reaches the timeline as `feedback_submitted` and the log channel as `ticket.feedback`. `src/lib/tickets/stats.ts` feeds the `[stats.avg_response]` / `[stats.avg_rating]` placeholders (rolling 30 days from `ticket_stats_summary`, cached 5 minutes) for the opening message and the closing DM. The web-admin stats page reads the same `ticket_stats_*` functions.
- `src/lib/tickets/tags.ts` and `src/commands/tag.ts`: canned answers, edited on the Tags tab. `/tag <name> [for]` posts one (staff only, autocomplete from the config cache); a tag with auto-reply and keywords posts itself once per ticket when a member's message contains a keyword (plain lowercase substring match, no regex from user input; the once-per-ticket guard is a `tag_replied` timeline entry cached on the open-ticket map). The dashboard reply box can paste a tag; `POST /tickets/:channelId/message` fills `[server.*]` / `[member.*]` with the opener.
- Context menus (`src/commands/create-ticket-from-message.ts`, `create-ticket-for-user.ts`, `pin-message.ts`): right-click entries, registered like slash commands and gated by the same role allowlist (their names contain spaces). "Create ticket from message" quotes the message into the form and stores its link on the ticket; "Create ticket for user" (staff) opens a ticket that belongs to the target, with the staff member as `created_by_discord_user_id`; "Pin in ticket" pins or unpins for staff. What a ticket started from lives in `src/lib/tickets/open/pending.ts` for the minutes between the menu and the form's submit, because a modal's customId can't carry a link; the category picker and the form carry its id, so only the form made for it can use it.
- DM-to-open (`dm_open_enabled`, General tab, off by default): a member who DMs the bot gets a Create ticket button for the one server that turned it on and has them as a member; the button, the category picker and the form then run the normal flow with the server resolved from the settings (`findDmTicketGuild` in `open.ts`). The DM's text is never read or stored, and one offer per person per ten minutes keeps a chatty DM from being answered line by line. Needs the `DirectMessages` intent, which is not privileged.
- `src/lib/voice/`, `src/commands/voice/` and `src/modules/voice/`: join-to-create voice channels (SW-335), in our own server and in streamers' servers. A hub (`discord_voice_hubs`, set up in web-admin for ours and on the dashboard for theirs) is a lobby: whoever joins it gets a voice channel of their own and is moved in. The channel goes away when the last person leaves.
  - **Making one.** `modules/voice/lobby.ts` is the only place that starts a channel, and the only one that asks whether voice may start in this server. The channel goes in the hub's category (the lobby's own when none is set), named from the hub's template (`{username}`, `{displayname}`), with its user limit and the lobby's bitrate. Somebody who already owns one is moved back to it, and rapid rejoins never make two. In a streamer's server `check-hub.ts` first looks at what the bot already knows, and after a no from Discord (`refusal.ts`) the lobby rests for a minute, so nothing goes round in circles. What is wrong shows on their dashboard (`problems.ts`).
  - **What stays open goes on**, also with voice switched off or without a plan: the commands, the buttons, changing owners and deleting when empty. Open channels are in `discord_voice_channels`, one per owner per server, mirrored in memory by `store.ts` so voice events never query. `lifecycle.ts` runs from `events/voiceStateUpdate.ts`, next to the activity tracker. Empty leftovers go when the bot starts, with every update of a streamer's server (`server-update.ts`, after a save and every hour), and on demand with `/voice-clean` (Manage Channels).
  - **Permissions** are worked out from the category's rules at every change (`overwrites.ts`). Lock and hide deny Connect and View Channel to everyone, whoever is in the channel at that moment stays in as a guest, and a ban denies both to one member. The owner and the bot always keep View Channel, Connect, Manage Channels and Move Members (an owner who is blocked from renaming loses Manage Channels). Discord refuses a rule with a permission the bot doesn't have, so those are left out.
  - **Commands and buttons.** The 17 `/voice-*` commands and the two buttons share `runVoiceAction` (`command.ts`): it finds the channel, checks the owner and makes one change per channel at a time. Discord allows two renames in 10 minutes; the third gets a "try again at" answer (`rename.ts`, `rename-limit.ts`). `/voice-reset` and **Reset to defaults** both run `resetChannel` (`actions.ts`).
  - **The pinned message** in each new channel lists the commands (`help.ts`) and the current settings. `refreshVoicePanel` (`channel.ts`) brings it up to date after every command and every save. A button works on the channel whose chat it is in.
  - **Inviting.** `/voice-invite @member` and the **Invite** button let somebody in past a lock or hide and send them the link by DM, or in the channel's chat when their DMs are closed. Without a member it makes a one-use, one-hour server invite, only for owners who may create invites there themselves. `invites.ts` keeps those in memory: a new member is let in when exactly one open link is gone from Discord. Two links used at once let nobody in, and a restart forgets them.
  - **Voice staff** (`staff_role_ids` in `discord_voice_settings`, or per hub) always get in, also in a full or locked channel, and can use every command on any channel. They can't be kicked or banned, and can't ban the owner. What they change isn't saved as the owner's settings.
  - **What an owner set** (name, limit, lock, hide, bans) is kept per hub in `discord_voice_owner_prefs` and used for their next channel (`prefs.ts`), unless the hub has `remember_owner_settings` off. Kicks, guests, transfers and claims aren't kept.
  - **Rename blocks.** `/voice-rename-block` keeps a member from renaming in the whole server (`discord_voice_rename_blocks`, `rename-block.ts`): their saved names go, and their channel gets the hub's name back. Web-admin lists and lifts the blocks of our own server.
  - `POST /cache/voice-hubs` drops what is cached and rewrites the open channels of our own server, so a saved setting applies right away. In a streamer's server the refresh after a save does that.
- `src/modules/analytics/`: how busy a streamer's server is. The listeners (`src/events/analytics/`) add up messages, reactions, joins and leaves in memory (`counter.ts`), `voice.ts` adds the people who are talking once a minute, and `jobs.ts` saves it: what happened within 5 seconds, and every server once a minute. After a save `tellDashboard` has an open dashboard read today again. `history.ts` reads the 30 days before the counting started, once per server. Totals per channel have no member id. Where the streamer counts per member, the counter also keeps messages, reactions and voice per member, without the channel; `departed.ts` erases who left, and `member-commands.ts` has `/rank` and `/leaderboard` for those servers. `where.ts` decides which channel something counts under, and if it counts. Our own server has its own activity tracker (`src/lib/activity/`).
- `src/modules/privacy/`: `/privacy`, in every server and also after a plan ended. It shows a member what we keep about them there, gives it as a file, deletes their activity and birthday, and stops the counting. The list behind it is `MEMBER_DATA` in `@repo/supabase`. `leavers.ts` erases what we counted about whoever leaves, and compares our own server with its member list for those who left while the bot was away.
- `src/modules/`: one folder per feature. A feature describes itself as a `BotFeature` (`modules/servers/feature.ts`): where it works, its commands, its buttons and forms, what the dashboard can ask for, and what to do when something was saved. It gets one line in `modules/features.ts`. A command that no feature names works in our own server only.
- `src/modules/servers/`: which server is this, and what may the bot do there. `access.ts` is the one place that decides (`own`, `active`, `ended` or `none`, kept for a minute). Ask `mayStart` before starting something new and `mayFinish` before finishing something that runs. `readServerAccess` gives null when the database couldn't be asked: do nothing then, and undo nothing. `sync-server.ts` brings one server up to date after a save, when the bot starts, and every hour. `lifecycle/` handles being added, kicked, and the person who added the bot losing their rights.
- `src/modules/commands/`: the slash commands of each server. `wanted.ts` says which ones a server should have, `set-commands.ts` compares that with what Discord has and sends only a difference, and `workflow-commands.ts` adds the commands of the streamer's workflows. After those come the ones of their Commands page (`src/modules/chat-commands/`), as far as the plan has room. Call `markCommandsDirty(guildId)` when a server's commands may have to change.
- `src/modules/members/`: which viewers who linked their Twitch account are in which streamer's server (`discord_server_viewers`), from joins, leaves, new links and the server's whole member list. Need that list yourself? `readMemberList(guild)` in `member-list.ts` reads it without keeping every member in memory, and throws when it isn't complete.
- `src/modules/chat-commands/`: the commands a streamer made for Twitch chat and Discord ([`@repo/commands`](../../packages/commands)), used with `/name`. Off unless `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET` and `TOKEN_ENCRYPTION_KEY` are set, because they ask Twitch things as the streamer.
- `src/modules/queue/`: the viewer queue in Discord. `/join`, `/leave` and the two buttons (`use.ts`), the message that shows who is next (`card.ts`), and telling people it's their turn (`turns.ts`). Every 5 seconds `jobs.ts` asks the database which cards are old and who wasn't told.
- `src/modules/messages/placed-message.ts`: a message with buttons that a server has at most once, posted and moved from the dashboard. The link message and the queue use it.
- `src/modules/workflows/`: hands what happens in a streamer's server to [`workflow-engine`](../workflow-engine): a slash command of a workflow, a press on a workflow button, somebody who joins, gets or loses a role, links their Twitch account, or has their birthday. Only what a live workflow or a waiting run listens for, and never what a bot did or a role we changed ourselves. Off unless `REDIS_URL` (the engine's Redis) is set; the bot says so once when it starts. Nobody in Discord waits for that Redis: they get their answer first.
- `src/modules/clips/`: `/clip`, which finds a clip of the streamer by its title and posts it. New clips are posted by rest-api.
- `src/modules/welcome/`: greeting new members, the join role and the button to agree to the rules.
- `src/modules/birthdays/`: `/birthday` and its button and form, the message on the day (`celebrate.ts`), the role that goes with it and who joined years ago (`server-years.ts`). `jobs.ts` looks what is due a few times a minute. How it works for a streamer is in [docs/discord-servers.md](../../docs/discord-servers.md#birthdays).
- `src/modules/invites/`: counts who joins through which invite link, and whether they stay. The listeners are in `src/events/invites/`.
- `src/modules/messages/` and `src/modules/message-schedules/`: the messages a streamer designs, and sending them at set times. Posts at a set time share `modules/servers/due-posts.ts`: it takes what is due, one server at a time, and tries again after an outage.
- `src/modules/role-buttons/`: buttons and dropdowns on those messages that give a role. What one person picks is done in order, so their last choice wins.
- `src/modules/ticket-panels/`: posts, updates and removes the ticket panels of a streamer's server.
- `src/modules/viewer-link/`: the message with the button where a viewer connects their Twitch account.
- `src/modules/roles/change-role.ts`: `changeRole`, the only way to give or take a role in a streamer's server. It checks the role, marks the change as the bot's own and then makes it.
- `src/modules/interactions/`: where every command, button, menu and form comes in. What doesn't work in a server gets the same short line for every reason, and nothing is saved.
- Our own server is the one in `DISCORD_GUILD_ID`. Without it, on a developer's computer, every server that no streamer added counts as our own.
- `src/lib/gateway-metrics.ts`: writes every 30 seconds to InfluxDB if the bot is connected to Discord, in how many servers it is and how fast Discord answers. `modules/interactions/commands.ts` adds every command that ran. Off unless `INFLUXDB_URL`, `INFLUXDB_TOKEN` and `INFLUXDB_ORG` are set.
- `src/lib/permissions.ts`: per-command role allowlists, checked in `modules/interactions/commands.ts` before any command runs.
- `src/http/`: internal Hono API that web-admin and web-streamwizard call after a save (see below). `server.ts` starts it, `app.ts` wires middleware and routers, `middleware/` holds the service token and guild checks, `routes/` has one router per feature.
- `src/scripts/deploy-commands.ts`: registers the commands that also work in a direct message.

## Adding a command

Create `src/commands/<name>.ts`:

```ts
import { SlashCommandBuilder } from "discord.js";
import type { Command } from "../types/discord";

export default {
  data: new SlashCommandBuilder().setName("hello").setDescription("Says hello"),
  async execute(interaction) {
    await interaction.reply("Hello!");
  },
} satisfies Command;
```

That's all for our own server. For streamers' servers, name the command in a feature (`src/modules/`). See [Slash commands](#slash-commands). Also add the name to `RESERVED_COMMAND_NAMES` in `packages/workflows/src/catalog/discord-command.ts`, so no workflow or command of a streamer can take it.

If an option needs suggestions as the user types, call `.setAutocomplete(true)` on it and add an `autocomplete` handler to the command export: `modules/interactions/route.ts` passes autocomplete interactions on to it:

```ts
async autocomplete(interaction) {
  const focused = interaction.options.getFocused().toLowerCase();
  await interaction.respond(
    SOME_LIST.filter((v) => v.includes(focused))
      .slice(0, 25)
      .map((v) => ({ name: v, value: v }))
  );
},
```

### Restricting a command to specific roles

Permissions are per-command, per-guild role allowlists, not a global tier system. A command with no configured roles is open to everyone; when the roles can't be read, it doesn't run and the member is told to try again; once at least one role is added, only members holding one of those roles can run it. No code change needed on the command itself: it's all managed at runtime:

```
/permissions set command:status role:@staff   # restrict /status to @staff
/permissions set command:status role:@mods    # @mods can also use it now (OR, not AND)
/permissions remove command:status role:@mods # revoke just that role
/permissions view command:status              # see who's allowed
/permissions view                              # see every restricted command
```

`/permissions` itself can only be run by the **server owner**. Discord has no "owner" permission flag, so this is checked in code (`interaction.user.id === interaction.guild.ownerId`) rather than via `setDefaultMemberPermissions`: the `ManageGuild` default on the command just hides it from members without Manage Server in their client, it isn't the actual gate. No bootstrap problem either way: the owner always exists and always has access: `canRunCommand` skips role allowlists for the owner on every command, so even restricting `/permissions` itself can't lock them out.

The web-admin Discord dashboard (`/discord/permissions`) edits the same table and refreshes the cache through the internal API.

Mappings live in the `discord_command_permissions` table in Supabase (`guild_id`, `command_name`, `role_id`) and are cached in-memory per `guild+command` for 5 minutes (`src/lib/permissions.ts`); `/permissions set`/`remove` invalidate the cache immediately so changes apply right away. Commands run outside a guild (DMs) are always unrestricted, since there's no guild role context to check.

The `command` option autocompletes against the currently loaded command names (`Command.autocomplete` in `permissions.ts`, called from `modules/interactions/route.ts`): there's no fixed list to maintain, it always reflects whatever's in `src/commands/`.

## Adding an event listener

Create `src/events/<name>.ts`:

```ts
import { Events } from "discord.js";
import type { BotEvent } from "../types/discord";

export default {
  name: Events.GuildMemberAdd,
  execute(member) {
    console.log(`${member.user.tag} joined`);
  },
} satisfies BotEvent<typeof Events.GuildMemberAdd>;
```

Picked up automatically on next start, no registration needed in `index.ts`.

## Internal API (web-admin and web-streamwizard)

The Discord pages of both dashboards write settings straight to Supabase, then call the bot so changes land without a restart. The bot always serves `GET /health` (`src/http/`) and mounts the dashboard API when `SERVICE_PUBLIC_KEYS` (or the older `DISCORD_BOT_SERVICE_JWKS` or `DISCORD_BOT_INTERNAL_SECRET`) is set. The old secret only opens the routes of our own server. Without any of the three saves still apply once the in-memory caches expire (permissions 5 min, activity and streamers' servers 60 s).

Every call has a 60-second service token (`@repo/service-token`, audience `discord-bot`). The bot checks it with public keys only. A token signed for ws-server or rest-api is refused here, and the other way round.

| Paths | Scope | Who |
|---|---|---|
| `/internal/guilds/:guildId/*`, our own server | `discord-guilds` | web-admin |
| `/internal/servers/:guildId/*`, one streamer's server | `discord-servers`, and the token names that server | web-streamwizard, web-admin |
| `/internal/viewers/*`, one viewer who linked their accounts | `discord-viewers`, and the token names that viewer | web-streamwizard, web-admin |

| Env var | Where | Notes |
|---|---|---|
| `SERVICE_PUBLIC_KEYS` | bot | Public keys of our services in one line, the same in every app (see [`@repo/service-token`](../../packages/service-token)). Not secret. |
| `DISCORD_BOT_SERVICE_JWKS` | bot | Older form: public keys of the callers (web-admin and web-streamwizard) as a JWKS, from `packages/service-token/scripts/generate-keys.ts`. Counts next to `SERVICE_PUBLIC_KEYS`. Not secret. |
| `WS_SERVICE_SIGNING_JWK` | web-admin, web-streamwizard | Each its own signing key, the same one it uses for ws-server. Secret. |
| `DISCORD_BOT_INTERNAL_SECRET` | bot + web-admin | Old shared secret, still accepted while web-admin moves to tokens (web-admin sends it instead of a token while it's set). Only for our own server's routes. Removed in the next release. |
| `DISCORD_BOT_INTERNAL_PORT` | bot | Defaults to `3010`. |
| `DISCORD_BOT_INTERNAL_URL` | web-admin, web-streamwizard | e.g. `http://discord-bot:3010` on the internal Docker network. |

Don't publish the port on a public domain. Every route except `GET /health` needs `Authorization: Bearer <service token>`.

### Telling the dashboard

When a channel or role in a streamer's server changes, or what the bot may do there, the bot tells the open dashboard of its owner through ws-server (`src/modules/servers/dashboard-signal.ts`, listeners in `src/events/dashboard/`). The message only names the server. The dashboard then asks Discord for the lists again.

| Env var | Notes |
|---|---|
| `WS_SERVER_URL` | ws-server. Optional: without it nothing is sent, and the dashboard only looks again when somebody comes back to its tab. |
| `WS_SERVICE_SIGNING_JWK` | The bot's own signing key, with svc `discord-bot`. Secret. ws-server needs its public half in `SERVICE_PUBLIC_KEYS` or `WS_SERVICE_JWKS`. |
| `INFISICAL_KMS_URL`, `KMS_KEY_ID`, `KMS_CLIENT_ID`, `KMS_CLIENT_SECRET` | The same key in Infisical, in place of `WS_SERVICE_SIGNING_JWK` ([`@repo/service-token`](../../packages/service-token)). |

### For streamers' servers and viewers

The paths, what they accept and what they answer are in [`@repo/discord-bot-client/contract`](../../packages/discord-bot-client), which both sides import. A feature makes its routes with `serverRoute()` (`src/http/server-route.ts`) in its own folder and lists them in its `BotFeature`. To say no, throw a `BotRefusalError` with a sentence for the user.

### For our own server

All live under `/internal/guilds/:guildId`, and the bot must be in that guild:

| Route | Does |
|---|---|
| `POST /cache/permissions` `{ commandName? }` | Drops cached role allowlists (one command, or all). |
| `POST /cache/activity` `{ trackingDisabled }` | Drops cached activity settings; closes open voice sessions when tracking was turned off. |
| `POST /cache/log-settings` | Drops cached log channel settings. |
| `POST /cache/tickets` | Drops the cached ticket settings, categories and products. |
| `POST /cache/voice-hubs` | Drops the cached join-to-create hubs. |
| `POST /verified-role` `{ oldRoleId, newRoleId }` | Moves members from the old verified role to the new one, in the background. |
| `POST /ticket-panel` `{ channelId? }` | Posts the ticket panel and removes the previous one. `channelId` moves it, `null` removes it, omitted re-posts it in place. |
| `POST /tickets/:channelId/claim` `{ discordUserId }` | Claims the ticket as that admin's Discord account. |
| `POST /tickets/:channelId/close` `{ discordUserId, reason? }` | Closes the ticket as that admin's Discord account, with an optional reason. |
| `POST /tickets/:channelId/release` `{ discordUserId }` | Gives a claimed ticket back. |
| `POST /tickets/:channelId/priority` `{ discordUserId, priority }` | Sets `low`, `medium`, `high` or `null`. |
| `POST /tickets/:channelId/subject` `{ discordUserId, subject }` | Rewords the subject. |
| `POST /tickets/:channelId/move` `{ discordUserId, category }` | Files the ticket under another category (slug): moves the channel when that category has its own Discord category and rewrites its permissions. |
| `POST /tickets/:channelId/members/add` / `members/remove` `{ discordUserId, targetDiscordUserId }` | Lets someone into the ticket, or takes them out. |
| `POST /tickets/:channelId/close-accept` / `close-reject` `{ discordUserId }` | Answers the opener's close request: accepting closes the ticket like a staff close, rejecting keeps it open. |
| `POST /tickets/:channelId/transfer` `{ discordUserId, targetDiscordUserId }` | Makes another member the ticket's owner; the previous owner stays as an added member. |
| `POST /tickets/:channelId/message` `{ authorName, authorAvatarUrl, content }` | Posts a staff reply in the ticket, credited to the sender. |
| `POST /welcome-cleanup` `{ previousChannelId }` | Deletes the bot's welcome posts from the previous welcome channel, in the background. |
| `POST /test-welcome` `{ discordUserId }` | Posts a mock welcome for that member without touching `join_number`. |
| `POST /built-messages/:id/publish` `{ channelId }` | Sends the saved message-builder draft to that channel, or updates what an earlier publish left there. |
| `POST /built-messages/:id/delete` | Removes the published message from Discord and deletes the row. |
| `POST /announcements/:id/post` | Posts the saved announcement in its channel, or updates the message an earlier post left there. |
| `POST /announcements/:id/delete` | Removes the announcement from Discord and deletes the row. |
| `POST /channels` `{ name }` | Creates a read-only text channel. 409 with `code: "name_taken"` when the name exists. |

To add a route here: create or extend a router in `src/http/routes/`, read the guild with `c.get("guild")`, and mount new routers in `src/http/app.ts`.

## Log channels (platform and server events)

`src/lib/log-channel/` posts events to the log channels picked in web-admin under `/discord/logs/settings`. Each event type can go to its own channel; types without one use the default channel. Only the StreamWizard server (`DISCORD_GUILD_ID`) has a log channel: log settings of any other server are ignored.

The events come in groups that share one pipeline:
- **Platform events**: new user, Discord linked or unlinked, account deleted (with the reason: requested, or revoked on Twitch), plan granted, changed or revoked, admin role granted or revoked (with the admin who did it, when it was done in web-admin), feedback submitted, dashboard setting changed. Emitted by SQL triggers (`emit_platform_event`) and web-admin (`emitPlatformEvent`). Always stored, even when turned off.
- **Twitch events**: clip sync started, completed (count and duration) or failed (with the error), Twitch token refresh failed (one per user per 6 hours, `emit_twitch_token_refresh_failed`), stream online failed (the rest-api EventSub handler couldn't find the stream or its VOD). Clip sync events come from a trigger on `twitch_clip_syncs.sync_status`; the sync stores its error in `twitch_clip_syncs.last_error`. Always stored.
- **EventSub events**: the streamwizard-bot's own Twitch EventSub connection. Connected (first session after a start), connection lost (with the close code or keepalive silence), reconnected (downtime and attempts), session moved by Twitch (off by default, routine), subscription revoked, conduit update failed. Emitted by `apps/streamwizard-bot/src/lib/eventsub-log.ts` from the receiver's lifecycle events, the moment they happen. Always stored. These are the trail; the alert for an outage over a couple of minutes comes from the fleet alert engine (`eventsub.disconnected`), not from here.
- **Ticket events**: opened, claimed, closed, and staff replies sent from the dashboard. Emitted by the bot from the same place the ticket timeline is written (`recordTicketEvent` in `src/lib/tickets/events.ts`), with `source` set to `discord` or `dashboard`. Always stored. Every close goes through `finalizeTicketClose` (`src/lib/tickets/close/close.ts`) and carries a `close_code`; a close nobody clicked for, like a ticket channel deleted by hand, has no actor and the embed says why instead. These replaced the old per-close embed and its `log_channel_id` ticket setting; the migration moved that channel into the per-type routing. Set `WEB_ADMIN_URL` so the embeds link the ticket's dashboard page.
- **Content events**: blog posts, guides and Minecraft challenges published, updated, scheduled (updates to live posts too), taken down or trashed, emitted by web-admin and the rest-api scheduler. `content.outdated` is a monthly list of live posts people still open that weren't updated for 180 days, from rest-api. Comments and review requests (`content.commented`, `content.review_changed`) are emitted by the database functions that store them (`cms_add_comment`, `cms_set_review_state`), once each. They quote drafts, so keep them in a channel only admins can read. Comments by readers of the site (`content.reader_comment_waiting`, once until nothing waits on that post, and `content.reader_comment_reported`, for the first open report on a comment) come from `post_reader_comment` and `report_reader_comment`; they name the post, never the reader or the text. Set `WEB_ADMIN_URL` for the button that opens the comment, the post or the page with reader comments. Always stored.
- **Server events** (`src/events/server-log/`): members joining, leaving, kicked, banned, unbanned, timed out, nickname and role changes; messages edited, deleted, bulk deleted; roles, channels and server settings changed; invites and voice (off by default). Emitted by the bot through `emitServerEvent` (`src/lib/server-log/emit.ts`), which skips types that are turned off. Moderators and reasons come from the audit log (`src/lib/server-log/audit.ts`).

How delivery works:
- `platform_events` in Supabase is the queue. The bot claims pending rows, posts one embed each and marks them delivered. Events queue up while the bot is offline and go out when it's back.
- A Realtime insert subscription wakes the worker right away, and a 30 s poll catches anything Realtime missed. Failed posts retry with backoff (5 s doubling, capped at 30 min, 12 attempts). A claim counts as an attempt, so an event the bot claimed 12 times without reporting a result (it stopped mid-delivery every time) is marked `failed` by the next claim.
- Messages are sent with `nonce` = event id and `enforceNonce`, so a crash between posting and marking doesn't post twice, and with no allowed mentions, so logged text never pings. The one exception is a comment on a post: `src/lib/log-channel/message.ts` puts the admins it mentions in the message text and allows exactly those Discord ids, which the database looked up (`mention_discord_ids`).
- The bot runs as a single instance. On startup it clears leases that have run out; an event that was mid-delivery when the bot stopped goes out again once its 60 s lease is over.
- Routing lives in `discord_guild_settings.log_channel_id` (default channel), `log_ignored_channel_ids` (no message logs there) and `discord_log_event_settings` (per-type on/off and channel). No channel means the event is marked `skipped`.
- Message edits and deletes aren't logged in log channels, ignored channels, open tickets, or for bots and webhooks. Old text is only known for messages the bot saw since its last restart.
- Delivered and skipped events are deleted after 30 days and failed ones after 90 (`purge_data_past_retention`, pg_cron); pending ones stay until they are posted, skipped or failed. Message text in `platform_events` is removed after 30 days (`purge_platform_event_message_text`, pg_cron) and when the author deletes their account. The first 200 characters of a comment on a post, and of the text it quotes, go with the event. Feedback descriptions and ticket subjects on a user's events go when they delete their account.

Setup in Discord:
- Developer portal: turn on the **Server Members** and **Message Content** privileged intents. Direct Messages (for DM-to-open) needs no portal toggle.
- In a streamer's server the bot asks for its permissions when it's added (`BOT_PERMISSIONS` in web-streamwizard's `lib/discord/permissions.ts`). The two lines below are for our own server.
- Join-to-create voice channels: the bot's role needs **Manage Channels**, **Manage Roles** (to set channel permissions), **Move Members**, **View Channel** and **Connect**, in the lobby and in the category channels are made in. To post and pin the command list in each new channel's chat it also needs **Send Messages**, **Embed Links**, **Read Message History** and **Pin Messages**, and **Create Invite** for `/voice-invite` links; without them the channel still works, just without the list or links. A category holds at most 50 channels.
- Server: give the bot's role **View Audit Log** (without it, moderators show as unknown and kicks show as leaves) and access to the channels you want logged.

Adding an event type: add it to `PLATFORM_EVENTS` in `packages/schemas/src/platform-events.ts` (label, group, default) and its payload to `PlatformEventPayloads` in `packages/types/src/platform-events.ts`, emit it once, and add its style in `embed-kit.ts` and its formatter in `formatters.ts` or `server-formatters.ts` (the bot doesn't type-check until you do). Run `bun test` for the formatter and diff tests.

## Running locally

From the repo root:

```bash
bun dev --filter=@repo/discord-bot
```

Local needs a Discord app of its own, not the one of staging. Two bots with one token both answer, and the local one looks in the local database.

## Slash commands

The bot sets the commands of each server itself: when it starts, when it's added, and when a switch or a workflow command changes. Our own server gets everything in `src/commands/`, a streamer's server only what belongs to the features that are on there.

That goes for the dev bot too: start it, and your test server has the commands. When Discord doesn't take a command, or takes no more new ones that day, the others are set anyway, and the streamer reads about it on their dashboard.

Four commands also work in a direct message: `/link`, `/clips`, `/ping` and `/status`. Discord wants those registered for everybody, and that is all the script does: it never touches a server. Run it when one of the four changes:

```bash
cd apps/discord-bot
bun run deploy-commands
```

This always uses the dev settings, so it only changes the dev bot. For staging and production, run it in a terminal in the deployed bot container. That has the settings already and starts in `apps/discord-bot`:

```bash
bun run src/scripts/deploy-commands.ts
```

Does the app still have a `DOPPLER_TOKEN` in Dokploy? Then put `doppler run --` in front.

Don't remove `DISCORD_GUILD_ID` from the settings. In production the bot doesn't start without it, web-streamwizard doesn't either, and rest-api (go-live posts, live role) and web-admin (Discord pages) switch those features off.
