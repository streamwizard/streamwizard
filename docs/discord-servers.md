# The Discord bot in streamers' servers

For the team that builds, runs and supports it. Streamers who are invited can put the StreamWizard bot in their own Discord server. It posts when they go live, shares clips and recaps, gives roles to viewers from Twitch, welcomes people, keeps numbers in channel names, copies the Twitch schedule, tracks invite links, and runs tickets and temporary voice channels. Their workflows can also use it: slash commands and buttons that start something, messages, threads, forum posts, events and roles. The commands on their Commands page work in Twitch chat, and in their server with `/`.

It's free and invite only for now.

- [Three kinds of servers](#three-kinds-of-servers)
- [Inviting somebody](#inviting-somebody)
- [Limits](#limits)
- [What we keep](#what-we-keep)
- [How the parts talk](#how-the-parts-talk)
- [A streamer says it doesn't work](#a-streamer-says-it-doesnt-work)
- [Turning it off](#turning-it-off)
- [Release checklist](#release-checklist)
- [Going back](#going-back)

## Three kinds of servers

| Server | How we know | What the bot does |
|---|---|---|
| **Our own** | Its id is in `DISCORD_GUILD_ID`. It never has a row in `discord_servers` | Everything it always did, set up in web-admin under **Discord** |
| **A streamer's** | It has a row in `discord_servers` | What the streamer switched on, set up on their dashboard |
| **Unknown** | Any other server | Nothing is saved and nothing is posted. A command gets one short answer that only the person who typed it sees. When the bot is added to such a server, it leaves again |

A streamer's server is **active** or **ended**. It ends when the invite is over, the owner is banned, staff turned it off, or the Discord account that added the bot can't manage the server any more. In an ended server nothing new starts, and what is running still finishes: a ticket can be closed and a live post gets its end. After 14 days the bot takes back the roles it gave and leaves.

"We couldn't ask" is never "no". When Discord, Twitch or the database doesn't answer, everything stays as it is until the next try.

## Inviting somebody

In web-admin: **Discord → Streamer servers → Invite**. Pick the account, and a last day and a note if you want. They need to have signed in to StreamWizard once. They don't get a message, so tell them yourself.

An invite is a plan like any other: plan `discord_bot_invite` of the product `discord_bot`. You change its end date and note under **Open their plans** in the row's menu.

From then on their dashboard has **Discord bot** in the menu. There they press **Add to server**, pick a server at Discord (they need Manage Server there), and switch on what they want.

The bot asks to be an administrator there, so private channels and new features work without another visit to Discord. It also asks by name for the 18 permissions it uses, for when somebody unticks Administrator. Which ones and what needs them is in `BOT_PERMISSIONS` (`apps/web-streamwizard/src/lib/discord/permissions.ts`).

- **A bot that was added before this** keeps the permissions it had and goes on working. The overview has a **Make it administrator** button.
- **The bot's own role still has to be above a role it gives.** Administrator doesn't change that.
- **Private channels** are only in the lists when the Discord account that added the bot can see them too, or when somebody let the bot in on purpose.
- **The bot token is a key to every server.** If it leaks, reset it in Discord's Developer Portal right away.

**Withdraw** in the same menu ends the invite. Invite them again within 14 days and the bot goes on with the same settings.

## Limits

They are in the table `discord_plan_limits`: one row `free` for everybody, and a row for a plan that gets other numbers.

| Column | Free | Counts per |
|---|---|---|
| `max_servers` | 3 | account |
| `max_alert_targets` | 5, their own channel not counted | server |
| `max_clip_rules` | 1 | server |
| `max_reward_roles` | 2 | server |
| `max_ticket_panels` | 3 | server |
| `max_voice_hubs` | 2 | server |
| `max_messages` | 10 | server |
| `max_message_schedules` | 5 | server |
| `max_stat_channels` | 3 | server |
| `max_invite_extras` | 10 invite links with a role or a welcome text. One that is gone doesn't count | server |
| `max_commands` | 10 | account |

The database holds them (`discord limit reached: <column>`). `max_commands` counts the workflows that are on, and is held when one is saved or switched on (error `WF412`, also for a name that is taken). The dashboard reads the same table, so a new number shows up there by itself.

**To change one,** add a migration that updates the row. Don't do it by hand on staging or production. A lower number deletes nothing: who is over it keeps what they have and can't add more. Lobbies for voice channels are the exception, the ones over the limit stop and say so.

Three limits are the same for everybody and aren't in that table:

- **25 ticket subjects** per server, because a menu in Discord fits no more. One that is archived doesn't count.
- **Every ticket panel in a server has a name of its own.** Capitals don't make a difference.
- **30 sends in 10 minutes** per server for all buttons on the dashboard that post or make something in Discord: tests, messages, ticket panels and invite links together. Taking something away always works.

Our own server has no limits in that table.

## What we keep

Settings stay until the streamer changes them. The rest has a period, and [section 1.3 of the privacy runbook](./compliance-workflows.md#13-automatic-deletion-of-old-rows) has the full list. In short:

| What | How long |
|---|---|
| Posts we made (alerts, clips, recaps, messages from workflows) | 90 days |
| Tickets, with their files | 12 months after they close |
| A picture for a banner or a text block | It's a file in the streamer's media library, so it stays until they delete it there or delete their account |
| A role we took off again | 7 days |
| A role that waits for somebody | 30 days for a reward nobody claimed, the days set in the workflow, or 180 days after somebody left the server |
| Which link somebody came in through | As long as the server is with us. When they leave, we empty their Discord id |
| How busy a server is: totals only, no member ids | 90 days per hour, 24 months per day, channel, emoji and stream |
| How active each member is, where the streamer counts that | 90 days, or until they leave, say no with `/privacy delete`, or the streamer turns it off |
| A viewer's linked Twitch and Discord account | Until they unlink or delete their account |
| Somebody's place in the queue to play along | Until the queue is over: 30 minutes after the stream, a day without one, or when the streamer empties it |

What deletes everything about a server:

| What happens | Then |
|---|---|
| The bot is removed, or leaves after 14 days | Settings and data stay 30 days, in case it's added again. Then everything goes, the files of tickets first |
| **Danger zone → Delete this server's data** on the dashboard | The bot leaves and everything goes at once |
| The streamer deletes their account | The same, for all their servers |

The job `discord-clean-up` in rest-api does this once a day. A server that staff turned off stays on the list of turned-off servers after all of that.

## How busy a server is

The page of a server shows its busiest channels and hours, who comes and goes, how people talk, what stands out, and what a stream does to it. It's off until the streamer presses **Start counting**.

- **The bot adds up, the database keeps.** The bot counts in memory (`src/modules/analytics/`). What somebody writes and who joins is saved within 5 seconds. Once a minute it saves for every server, also when nothing happened, so an hour in which the bot was off isn't shown as a quiet one, and it adds the time in voice. `add_discord_activity()` turns that into totals per hour, day, channel and stream, and looks up if the streamer was live.
- **Nobody is in the totals.** They never have a member's id or a word of what was written. The emoji come from reactions only, never from a message.
- **Which channels count:** the ones every member can see, through `@everyone` or the role people get when they join. A private channel only counts when the streamer ticks it under **What counts**. Tickets and private threads never count. A thread counts under its channel, and a voice channel the bot made under its lobby.
- **Time in voice** counts for people who are in a channel with at least one other person, and aren't muted, deafened or in the AFK channel. Bots never count.
- **A day** ends at midnight in the time zone of the server, which starts as the one of the streamer's browser. The 7, 30 and 90 days have today in them, but only whole days are compared with the ones before, because today isn't over.
- **The first day is full.** When the counting starts, the bot reads the messages of the 30 days before, once per server, in the channels that count (`history.ts` in `src/modules/analytics/`). Only totals are saved. `discord_analytics_history` says how far it is: each channel is saved when it is done, so a restart goes on with the next one, and what fails is tried again after a minute. Reactions count on the day of their message. Channels where the bot misses View Channel or Read Message History are skipped.
- **What Discord doesn't keep starts at the start:** time in voice, who joined or left, and everything per member. Those days have `read_seconds` instead of `counted_seconds`, so the page says "since 5 Mar" and never shows a zero nobody counted.
- **Today is live.** After every save the bot tells the open dashboard through ws-server (`streamwizard.discord_activity`), and the page reads today's totals again, at most every 5 seconds. Without that connection the page is right again when somebody comes back to its tab.
- **Download** gives the period on the page as a CSV file: per day, per channel or per invite link, today included. Only totals, on the clock of the server, which is in the file name. What wasn't counted is empty, never zero, and the last column of a day says how much of it was counted. A link of a member without a name of its own gets a number instead of its address, because Discord tells who made an address. The columns are in `lib/discord/analytics/export.ts` of web-streamwizard.
- **When the database is away,** what was counted waits in the bot and is saved later, up to an hour back.

### Counting per member

The list of most active members needs a count per member. It has a switch of its own (`analytics_members_enabled`), which is off until the streamer turns it on.

- **The members are told first.** Turning it on asks for a channel. The bot posts what is counted and how to say no, and only then the switch goes on.
- **What is saved:** per member and per day the number of messages, reactions given and seconds in voice, in `discord_daily_activity`, the table our own server also uses. Never the channel, the hour or the text. Names and pictures aren't saved: the page asks the bot for them.
- **Commands:** members get `/rank` (their own numbers, only they see the answer). `/leaderboard` only comes when the streamer allows it (`analytics_leaderboard_enabled`).
- **Saying no:** `/privacy delete` erases somebody's numbers in that server and remembers that they don't want to be counted. The database checks that at every save.
- **What goes when:** after 90 days, when somebody leaves (also when that happened while the bot was away), and everything at once when the switch goes off or the counting stops. The totals stay.

## What members can do with their own data

Most members have no StreamWizard account. So `/privacy` is in every server with the bot, also where nothing is counted, and it stays when a plan ends: what was saved is still there for a while then.

- **`/privacy info`** shows what we keep about them in that server, if their activity is counted, and where to report a problem with the bot. That goes to us, not to the streamer.
- **`/privacy download`** gives the same as a file, without anybody else's name or message.
- **`/privacy delete`** and **`/privacy resume`** stop the counting and start it again. Deleting takes their activity. Tickets and roles stay.

`MEMBER_DATA` in `packages/supabase/src/queries/discord/member-data.ts` says for each table what it is, if `/privacy delete` deletes it and what happens when somebody leaves. **A new feature that saves a member's Discord id adds a line there.** The tests fail until it does, and until `delete_discord_member_activity()` and `forget_departed_discord_members()` delete what the list promises.

## How the parts talk

Work between apps goes through the database: one app saves a row, another picks it up within seconds or minutes. So nothing is lost when an app is down for a moment. The bot is called directly only for what somebody is waiting for.

| Part | Does |
|---|---|
| **web-streamwizard** `/dashboard/discord`, `/discord/link` | Adding the bot, all settings, removing the bot. The second one is where viewers connect their Twitch account, and undo it |
| **web-admin** `/discord/servers` | Invites, every server with its problems, turning one off |
| **discord-bot** `src/modules/` | What needs a live connection: buttons, commands, welcome, tickets, voice, timed messages, counting invites, adding up how busy a server is, the queue to play along, noticing that it was added or kicked |
| **rest-api** `src/modules/discord-servers/` | What runs on a clock or starts at Twitch: the jobs below |
| **workflow-engine** `src/modules/steps/discord/` | Discord steps in workflows |
| **Database** | Who may start something (`active_discord_servers`), limits, periods |

The jobs, as they're listed in web-admin on the API page:

| Job | Every | Does |
|---|---|---|
| `discord-alerts` | minute | Asks Twitch who is live |
| `discord-alert-posts` | 20 seconds | Sends, updates and ends live posts |
| `discord-alert-names` | day | Names and pictures of the channels in alerts |
| `discord-clips` | minute | Posts new clips |
| `discord-clip-views` | 10 minutes | View counts, for rules with a minimum |
| `discord-recaps` | minute | Posts the recap after a stream |
| `discord-server-live-roles` | minute | Repairs the live role |
| `discord-viewer-checks` | 20 seconds | Asks Twitch who follows, subscribes, is a VIP or moderates |
| `discord-role-grants` | 20 seconds | Puts roles on and takes them off |
| `discord-role-checks` | minute | Looks for roles the bot can't give any more |
| `discord-schedule` | 10 minutes | Copies the Twitch schedule to server events |
| `discord-stats` | 10 minutes | Numbers in channel names |
| `discord-clean-up` | day | Leaves servers that ended, deletes old data |

They only run where rest-api has `DISCORD_BOT_TOKEN`.

A web app calls the bot through [`@repo/discord-bot-client`](../packages/discord-bot-client) with a token that names one server or one viewer. When the bot can't be reached, the setting is still saved and the bot reads it within a minute.

The other way round, the bot tells an open dashboard that something changed in Discord: a channel, a role, or what the bot may do. That goes through ws-server, and the page asks Discord for its lists again, at most every 5 seconds. A page also looks again when somebody comes back to its tab, so that works while the bot is down.

## A streamer says it doesn't work

1. **Look at the server.** web-admin, **Discord → Streamer servers**, then **Details** in the row's menu. It shows the state, since when, and every problem with its code. The streamer sees the same problems as sentences on their own page of that server.
2. **Not in the list?** Then the bot was never added through the dashboard. Do they have an invite? An invited account is in the list above it.
3. **State isn't Active?** Then nothing new starts. The table below says why.
4. **Active, with a problem?** Look up the code.
5. **Active, no problem?** Is the feature switched on? Is the job running (API page in web-admin)? Is the bot online? Then look in Sentry, in the project of the app that does the work.

| State in web-admin | What the streamer can do |
|---|---|
| Ended, "Whoever added the bot can't manage the server any more" | Add the bot again with a Discord account that has Manage Server |
| Ended, "The owner's invite is over" | Nothing. Invite them again if that's right |
| Ended, "The owner is banned" | Nothing |
| Removed | Add the bot again. Within 30 days their settings are still there |
| Turned off | Nothing. See the reason in **Details** |

### Problem codes

They're in `discord_server_problems`, with the feature they belong to. A problem goes away by itself once it works again. For a post that means the next one that gets through, so it can stay on the page for a while after it's fixed.

**Channels and messages** (alerts, clips, recap, messages, welcome, leave message, boost message)

| Code | What to do |
|---|---|
| `missing_permission` | Give the bot View Channel, Send Messages and Embed Links in that channel. A message with a picture also needs Attach Files. Alerts, clips and recaps that are still of use go out by themselves after that |
| `channel_gone` | The channel was deleted. Pick another one. What is still of use goes out there |
| `no_channel`, `no_message` | Pick a channel, or write the join message |
| `message_refused` | Discord didn't take the message. For alerts, clips and recaps it's in Sentry, and ours to fix. For a message they made themselves: check its links and pictures, and save it again |
| `not_sent` | Discord didn't answer in time, so one post may be missing. The next one goes out as usual |
| `design` | A timed message can't be sent as it's saved. The text says why. Open it, fix that and save it |
| `ping_role_gone`, `ping_not_allowed` | Pick another role to ping, or give the bot the permission to mention all roles. For everyone and here, the account that added the bot needs it too |
| `folder_gone` | The clip folder of the rule is gone. Pick another one |
| `clip_sync_off` | Automatic clip sync is off, so new clips only show up after a sync by hand. Turn it on in the settings |

**Roles** (live role, Twitch roles, join role, invite links, buttons and dropdowns)

| Code | What to do |
|---|---|
| `role_too_high` | In Discord, under Roles, drag the bot's role above the role it should give |
| `bot_cannot_manage_roles` | Give the bot Manage Roles |
| `role_gone`, `no_role_chosen` | Pick a role |
| `rules_not_posted` | New members get their role after they agree to the rules, but the rules aren't in Discord. Post them under **New member → Rules**, or pick **Right away** under **Role for new members** |
| `role_managed` | Discord or another bot manages this role. Pick another one |
| `role_too_powerful` | We don't hand out roles with rights to manage the server. Pick another one |
| `role_reserved` | The role is used for staff or for bot commands. Pick another one |
| `role_from_twitch` | People get this role for something on Twitch. Pick another one, or delete that Twitch role |
| `no_discord_account`, `streamer_not_in_server` | The streamer links Discord in their settings, or joins the server with that account |
| `twitch_not_connected`, `twitch_login_expired`, `twitch_permission_missing` | The streamer connects Twitch again in their settings |
| `not_affiliate` | Subscribers only exist for affiliates and partners |

**Voice**

| Code | What to do |
|---|---|
| `lobby_missing` | The lobby channel was deleted. Make a new one |
| `over_limit` | More lobbies than the plan allows |
| `missing_permission`, `category_permissions`, `missing_extras`, `cannot_delete` | Give the bot the permission the text names, in the lobby and in the category |
| `category_missing` | Pick another category |
| `category_full`, `server_full` | Discord allows 50 channels in a category and 500 in a server. Delete some, or pick another category |
| `slowed_down` | Discord asked us to slow down. It goes on by itself |

**Tickets**

| Code | What to do |
|---|---|
| `no_staff_role`, `staff_role_gone` | Pick a staff role |
| `no_discord_category`, `discord_category_gone`, `discord_category_full` | Pick another category for new tickets |
| `missing_permission` | Give the bot the permission the text names |
| `panel_gone`, `panel_empty`, `panel_unreadable` | Open the panel under **Tickets → Panels** and save it: that posts it again. An empty one first needs a subject that is switched on |

**Commands of their workflows**

| Code | What to do |
|---|---|
| `too_many_today` | Discord takes only so many new commands a day per server. The rest is added by itself later |
| `command_refused` | Discord doesn't take that command. Give it another name or description in the workflow |
| `missing_permission` | The bot may not add commands in that server. Add the bot again |

**Schedule, statistics and invites**

| Code | What to do |
|---|---|
| `missing_permission` | The schedule needs Create Events. A statistics channel needs View Channel, Connect and Manage Channels in that channel |
| `server_full` | The server has 100 events that aren't over yet, the most Discord allows. Delete some |
| `name_refused` | Discord doesn't take this channel name. Change the text around the number |
| `missing_manage_server` | The bot isn't an administrator and has no Manage Server, so Discord doesn't tell us how often a link was used. The page has a button that asks for it |
| `missing_manage_channels` | Give the bot Manage Channels. Without it the bot isn't told when a link is deleted, and can miss who came in through it |

### A workflow doesn't start from Discord

Look at the workflow's history first. A line there says why it was skipped.

| What they see | What it is |
|---|---|
| "That didn't go through. Try again in a minute." after a command or a button | The bot can't reach the Redis of the workflow engine. In Sentry it's in the project of the bot, tagged `workflows.intake`, once an hour. The rest of the bot works. Somebody who joined or got a role in that time doesn't start anything later |
| "This command isn't switched on right now." | The workflow was switched off or deleted. The command goes away by itself |
| "This button doesn't do anything right now." | No workflow that is on starts with a button of that name, and no run waits for it |
| Their command isn't in Discord at all | More commands on than the plan allows (the oldest ones stay), or one of the problem codes above. When no streamer has theirs: the bot runs without `REDIS_URL` |
| One from the Commands page isn't in Discord | Workflows get the plan's commands first, and names of the bot itself are taken. The Commands page says which of the two it is |
| `!name` does nothing in Discord | That is on purpose: `!` is for Twitch chat, Discord has `/` |
| Nothing from the Commands page works in Discord, in any server | The bot runs without one of its three Twitch settings ([part 3](#3-settings-in-infisical)) |
| "Connect your Twitch account to use this." | The command needs to know who they are on Twitch, for its answer or for who may use it. |
| The message with the Join button is behind | It changes at most every 10 seconds. After the bot lost a permission in that channel it looks again within 5 minutes. Somebody deleted it: post it again on the Queue tab |
| Nobody got "It's your turn" in Discord | Only who joined in Discord gets it. Do they take no private messages from this server? Then the bot says it in the channel of the message with the Join button, and without that message nowhere |
| Nothing after a poll ended | The bot has to see the channel, because it reads the result Discord posts there. After it was offline it also needs **Read Message History**, and looks at the last 100 messages of a channel, up to 12 hours back. A poll of the bot that a workflow ended within a minute starts nothing on purpose |
| Nothing after somebody joined a voice channel | The bot has to see that channel. A channel the bot made counts as its lobby, so the workflow has to be set to the lobby. The same person in the same channel counts once a minute, and nobody counts who was there already when the bot started |
| Nothing after somebody got a role | A role that a workflow, a Twitch role, a role button or a role dropdown gave starts nothing on purpose. Neither does one that was given while the bot was offline |

### Somebody didn't get the role or the text of an invite link

Discord doesn't say which link somebody used. The bot works it out from how often each link was used, and never guesses.

- **The link isn't known.** Several people joined at the same moment through different links, or somebody came in without one. They get the normal text and no extra role. The Invites page counts them under **Link unknown**.
- **The role comes later than the message.** That can take a minute. The message waits 10 seconds at most, and only in a server where a link has a text of its own.
- **They still have to accept the rules** of the server. They get both after that.
- **Invite tracking is off,** or the link belongs to somebody's temporary voice channel. Then it gives nothing.

**Two answers that aren't a bug.** Discord doesn't show the bot channels it can't see, so a setting can say "Hidden or deleted" for a channel that is still there: give the bot View Channel. And a viewer only gets a Twitch role after they linked their account.

## Turning it off

**One feature:** the streamer's own switch.

**One server:** web-admin, **Discord → Streamer servers → Turn off for this server**. You write down why, and only staff see that. The bot leaves right away and nobody can add it there. The owner keeps their invite and their other servers. **Allow again** takes it back; the owner then adds the bot again.

**One account:** **Withdraw** their invite. Nothing new starts in any of their servers, and the bot leaves after 14 days.

**Everywhere:** there's no button for this yet. Two steps stop it within a minute, and our own server keeps working:

1. In the Discord developer portal, turn **Public Bot** off. Nobody can add the bot to a new server.
2. In the Supabase SQL editor, turn off every server we have. Use a reason you can find again:

   ```sql
   INSERT INTO public.discord_blocked_servers (guild_id, reason)
   SELECT guild_id, 'Everywhere off: <why>' FROM public.discord_servers WHERE removed_at IS NULL
   ON CONFLICT (guild_id) DO NOTHING;
   ```

The bot stays in the servers for 14 days, so there's time to undo it. To turn it on again, with the same reason:

```sql
-- So nobody gets a pile of old alerts and clips.
SELECT public.restart_discord_posting(guild_id) FROM public.discord_blocked_servers WHERE reason = 'Everywhere off: <why>';
DELETE FROM public.discord_blocked_servers WHERE reason = 'Everywhere off: <why>';
```

Then turn **Public Bot** on again. Don't stop the bot or take its token away instead: that stops our own server too.

## Release checklist

Everything you do before the first streamer gets an invite, from top to bottom. Do it all for staging first, then again for production. Staging and production each need their own app at Discord.

Nothing of this is visible for people yet. A streamer sees the new pages only with an invite, and you give the first one in step 7.

### 1. Before you start

- [ ] The owner approved the new privacy policy. It goes live with this release.
- [ ] The person who owns the app at Discord has two-factor login on.

### 2. Discord Developer Portal

Open [discord.com/developers/applications](https://discord.com/developers/applications) and pick the app of this environment.

- [ ] **General Information**: the links to our terms and our privacy policy are filled in. **Interactions Endpoint URL** is empty. With an address there, commands and buttons don't reach the bot.
- [ ] **Installation → Install Link**: choose **None**. Streamers add the bot from their dashboard, so the bot needs no button of its own at Discord.
- [ ] **Bot → Public Bot**: **off** for now. You turn it on in [step 5](#5-release-in-this-order), when the new bot runs. The bot from before this release doesn't know streamers' servers.
- [ ] **Bot → Requires OAuth2 Code Grant**: **on**. The bot then joins a server only after our site said yes. Do you want to add the bot yourself with a plain link one day, for example to a new server of our own? Then turn it off for that moment.
- [ ] **Bot → Privileged Gateway Intents**: **Server Members** on, **Message Content** on, **Presence** off.
- [ ] **OAuth2 → Redirects**: add these three. Put the address of the site in front (the value of `NEXT_PUBLIC_BASE_URL`). Keep the ones that are there already.

  | Add this | It's for |
  |---|---|
  | `<site>/auth/callback/discord/install` | A streamer adds the bot |
  | `<site>/auth/callback/discord/viewer-link` | A viewer connects Twitch |
  | `<site>/auth/callback/discord/viewer-unlink` | A viewer disconnects Twitch |

- [ ] Press **Save Changes** on every page.

### 3. Settings in Infisical

An app that still has a `DOPPLER_TOKEN` in Dokploy reads its settings from Doppler: then these go there.

The signing key can also stay in Infisical KMS. Where this list asks for a `WS_SERVICE_SIGNING_JWK`, you then set the KMS settings instead, and the public key goes in `SERVICE_PUBLIC_KEYS` of the apps that check it. How: [The key in Infisical KMS](../packages/service-token/README.md#the-key-in-infisical-kms).

**New. Add these:**

| App | Setting | What to fill in |
|---|---|---|
| discord-bot | `REDIS_URL` | The same value as in rest-api. Without it the bot works, but nothing in Discord starts a workflow |
| discord-bot | `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, `TOKEN_ENCRYPTION_KEY` | The same values as in streamwizard-bot. Chat commands ask Twitch things as the streamer. Without all three the bot works, but the Commands page does nothing in Discord. `TOKEN_ENCRYPTION_KEY` opens the saved Twitch logins of every streamer, so only add it where the bot itself runs |
| workflow-engine | `DISCORD_BOT_TOKEN` | The same value as in discord-bot. Without it the Discord steps in workflows fail |
| discord-bot | `WS_SERVER_URL` | The same value as in rest-api. Without it a new channel or role only shows when somebody comes back to the dashboard's tab |
| discord-bot | `WS_SERVICE_SIGNING_JWK` | A new key, made with [`generate-keys.ts`](../packages/service-token/README.md#make-keys) for `discord-bot`. First release the apps, then add its public half to `WS_SERVICE_JWKS` of ws-server, and the bot's settings last: an older ws-server doesn't start with a name in that list that it doesn't know |
| web-streamwizard | `DISCORD_BOT_INTERNAL_URL` | The same value as in web-admin. Without it a change takes up to a minute, and the buttons that post a message or a ticket panel don't work |

**Change this one:**

- [ ] discord-bot, `DISCORD_BOT_SERVICE_JWKS`: a list of public keys. Add the key of web-streamwizard next to the one of web-admin. You don't make a new key: open `WS_SERVICE_JWKS` of ws-server, find the entry with `"svc": "web-streamwizard"`, and copy that entry into the `keys` list.

**Should be there already. Look if they are filled in:**

| App | Setting | Good to know |
|---|---|---|
| discord-bot | `DISCORD_GUILD_ID` | The id of our own server. In production the bot doesn't start without it |
| discord-bot | `NEXT_PUBLIC_BASE_URL` | The address of the website. The button for viewers goes there |
| web-streamwizard | `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID` | All four from the app and the server of this environment |
| web-streamwizard | `WS_SERVICE_SIGNING_JWK` | The secret half of the key you just copied |
| web-admin | `DISCORD_GUILD_ID`, `DISCORD_BOT_TOKEN` | Also needed when staff delete an account |
| web-admin | `DISCORD_BOT_INTERNAL_URL`, `WS_SERVICE_SIGNING_JWK` | For **Turn off for this server**. The old `DISCORD_BOT_INTERNAL_SECRET` isn't enough for that |
| rest-api | `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID` | Without the token the jobs for Discord don't run |
| rest-api, web-streamwizard, web-admin | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ASSETS_BUCKET` | For deleting the files of tickets. In web-streamwizard also for the media library, where the pictures in messages are: without them people can only pick a theme |
| web-streamwizard, discord-bot | `NEXT_PUBLIC_CDN_URL` | The public address of that same bucket, equal in both. The bot only takes a picture from the media library of whoever has the server (`assets/<user id>/`). `NEXT_PUBLIC_ASSET_CDN_URL` in web-streamwizard, when set, has to be the same address |

Dokploy gets the values from Infisical when it deploys. After the release every app has the new ones. A setting that is new for an app also needs its line in the app's **Environment** in Dokploy: [Settings from Infisical](./dokploy-deploy.md#settings-from-infisical).

### 4. Dokploy

- [ ] Give **discord-bot** the network of the workflow engine, the same as rest-api has: [Workflow engine](./dokploy-deploy.md#workflow-engine). It stays on `dokploy-network` too.
- [ ] The bot has no public address. Only our other apps talk to it.

### 5. Release, in this order

- [ ] **The database goes first.** The release run does this by itself, before the apps, and has to be green. On staging the apps [wait for their migrations](./dokploy-deploy.md#images-from-github) too.
- [ ] **Then the apps.** Dokploy builds them after the merge, in any order. That's fine, because nobody has an invite yet. Only discord-bot and web-admin belong together: until both are new, don't publish a message or a ticket panel in web-admin. An older bot can't read a message with a fold-out.
- [ ] **Watch paths.** Copy the lines of web-streamwizard, rest-api and discord-bot from [`infra/dokploy/watch-paths.txt`](../infra/dokploy/watch-paths.txt) into Dokploy (app → **General** → **Watch Paths**). Without this an app can miss a later update.
- [ ] **Slash commands, once.** In Dokploy, open a terminal in the new discord-bot container and run:

  ```bash
  bun run src/scripts/deploy-commands.ts
  ```

  Does the app still have a `DOPPLER_TOKEN` in Dokploy? Then put `doppler run --` in front.

  It answers with `Registering for direct messages: /clips, /link, /ping, /status` (in some order) and `Done.` These four are for direct messages with the bot. The bot gives every server its own commands by itself. Don't skip this: until it has run, a command from before can show up in a streamer's server.
- [ ] **Public Bot, last.** In the [Developer Portal](https://discord.com/developers/applications): look that **Bot → Requires OAuth2 Code Grant** is on, and turn **Bot → Public Bot** on. While it's off, only the owner of the app can add the bot.

### 6. Look at our own server

Nothing should be different there. Give the bot a few minutes after its start, then check:

- [ ] The bot is online. Its log has no line that `REDIS_URL` is not set.
- [ ] Each slash command is in the list once. Right after the release they can show twice for a while.
- [ ] `/clips` works. A ticket opens and closes. The voice lobby gives you a channel, and it goes away when you leave.
- [ ] In web-admin, **API** shows the jobs of [the list above](#how-the-parts-talk), and none of them fails.
- [ ] **Discord → Streamer servers** opens in web-admin. Nobody is invited there, and there are no servers.

### 7. Test in a private server

You need: a new Discord server with nobody else in it, a StreamWizard account with a Twitch channel you can go live on, and a second Discord account with a second Twitch account (the viewer). Give the second account no rights in the server.

None of this could be tried with the real Discord and Twitch before the release: until now everything ran against copies of them. So look closely. When something is different, write down the number and the time, and look in Sentry. The first 15 matter most. Don't invite a streamer before they all work.

**Adding the bot**

| # | Do this | You should see |
|---|---|---|
| 1 | Before the invite, open `/dashboard/discord` | "The Discord bot is invite only for now." There's no **Discord bot** in the menu |
| 2 | In web-admin, **Discord → Streamer servers → Invite**, pick your account | The account is in the list as **Invited**. After a reload, **Discord bot** is in the menu of the dashboard |
| 3 | Press **Add to server**, and stop on Discord's screen with **Cancel** | "You stopped at Discord, so nothing changed there." The bot isn't in the server |
| 4 | Press **Add to server** again, pick the test server and say yes | Discord asks to make the bot an administrator. You come back on the page of your server: "The bot is in your server." In web-admin the server is **Active** |
| 5 | Add the bot to another server with a link you typed yourself, not from the dashboard | It doesn't join, or it leaves again after about half a minute |

**Going live and roles**

| # | Do this | You should see |
|---|---|---|
| 6 | **Alerts**: pick a channel and press **Send a test** | The post is in the channel within seconds and pings nobody |
| 7 | Choose a ping, save, and go live on Twitch | One post within about a minute, with one ping. Some minutes later it has a picture of the stream |
| 8 | Change your title. Then end the stream | The post gets the new title. After the stream it says that it's over, or it goes when you chose that |
| 9 | In Discord, take **Send Messages** away from the bot in that channel, and press **Send a test** | A sentence names what's missing. Give it back, and the test works |
| 10 | **Twitch → Twitch roles**: pick a role for followers that stands under the role of the bot, save, and post the message with the button in a channel | The message is there with its button. A role above the bot's role can't be picked, and the page says why |
| 11 | With the second account, press that button, and connect. Its Twitch account follows you | Discord asks for permission, then our page says that you're connected. The role comes within a few minutes |
| 12 | With the second account, open the page again and disconnect | The role comes off within a few minutes |

**Turning it off**

| # | Do this | You should see |
|---|---|---|
| 13 | In web-admin, **Turn off for this server** | The bot leaves right away. Adding it again gives "We switched the bot off for that server." |
| 14 | **Allow again**, then add the bot again | Your settings are still there |
| 15 | Restart discord-bot in Dokploy | It's back within a minute or two, nothing is posted twice, and the commands and buttons still work |

**Tickets and voice**

| # | Do this | You should see |
|---|---|---|
| 16 | **Tickets**: pick a role for your team and a channel, and press **Post** | A message with a button, and a new category named Tickets |
| 17 | Open a ticket with the second account | A private channel. Your team sees it, somebody else in the server doesn't, and the ping goes to the right people |
| 18 | Write something, add a picture, then close the ticket | With **Send them a copy** on, the second account gets the conversation in a direct message |
| 19 | **Voice channels**: add a lobby and join it | You get a channel of your own and are moved into it. The buttons in its chat work. When you leave, it's gone |
| 20 | **Statistics channels**: add a channel, for example with your followers | The number is in the name of the channel within about ten minutes |

**New members and messages**

| # | Do this | You should see |
|---|---|---|
| 21 | **New member → Join message** and **Role for new members**: pick a channel and a role and save both. Start from one of the **Templates** with a banner, and add every variable to the text. Also set up **New member → Leave message**. Let the second account leave and join again | One welcome with their name, member number and profile picture on the banner, every variable filled in, a ping for that person only, and the role. The leave message has their name, without a ping |
| 21a | On the join message, press **Add another text** and save two more. Let the second account leave and join a few times | One of the texts each time, never the same one twice in a row. The picture and the rest stay the same |
| 22 | **New member → Rules**: pick **Make a new channel** and press **Post in Discord**. Under **Role for new members**, pick **After they agree to the rules** and save. Let the second account leave and join again | The rules are not in the list under **Messages**. They have a button **I agree**. The second account has no role until it presses it, and a second press changes nothing |
| 23 | Under **Rules**, choose **Take out of Discord** | The question says that new members get their role right away. **Role for new members** says so too |
| 24 | **Messages**: make a message with a banner with another font and size, your own picture on the right (from your Media) with space between, a 3D or hard shadow and a color of its own for both lines, the shadow, the border and the line around a picture, one with your own background colors and a smaller second line, a tall card, a text block with an author, a picture in all four places and two rows of two texts under each other, your own pictures on two other banners (upload one, take the other from your Media), a button that gives a role, and a role dropdown with two roles. Press **Post in Discord** | It looks like the preview. Pressing the button gives the role. Picking both roles in the dropdown gives both, and picking one of them after that takes the other off |
| 25 | Change the message and press **Update in Discord**. Then choose **Take out of Discord** | First there is a new message at the bottom of the channel, without "(edited)", and the old one is gone. Then it's gone from Discord, and still a draft on the page |
| 26 | Give a message a time a few minutes from now | It's posted at that time, once |
| 26a | Follow an announcement channel of the test server from another server. Pick that channel for a new message, switch on **Also send to servers that follow this channel** and post it. Then change it and press **Update in Discord** | The other server gets the post once, and then the new text in it, with "(edited)" under it. The switch isn't there for a normal text channel |

**Clips, recap and schedule**

| # | Do this | You should see |
|---|---|---|
| 27 | **Twitch → Clips**: make a rule, go live and make a clip. Automatic clip sync has to be on in your settings | The clip is in the channel within about ten minutes, with a player that works |
| 28 | **Twitch → Stream recap**: pick a channel and save, stream a while and end it | The recap comes a bit more than 20 minutes after the end. The numbers are right, and the part that folds out opens |
| 29 | **Twitch → Stream schedule**: switch it on, with a stream on your Twitch schedule in the next two weeks | The event is in Discord within about ten minutes, at the right time. Move the stream on Twitch, and the event moves too |
| 30 | **Twitch → Live role**: pick a role, with your own Discord connected, and go live | You have the role while you're live, and lose it after |

**Invite links**

| # | Do this | You should see |
|---|---|---|
| 31 | **Invite tracker → Switch on** | It counts from now on, without a visit to Discord |
| 32 | Make two links with **New link**. Let the second account join through one of them, leave, and join through the other | Each link counts one person. The first one doesn't count as still here |
| 32a | Give one of the links a role and a welcome text with the pencil. Let the second account join through it, with the join message on | The join message has that text, and they get the role within a minute |

**Workflows**

| # | Do this | You should see |
|---|---|---|
| 33 | Make a command that starts a new workflow, let that send a Discord message, and switch it on | The command is in the server within a minute. Use it with the second account: the message comes, and the run is in the history |
| 34 | Give that message a button, and make a second workflow that starts with it | Pressing the button starts the second workflow once |
| 35 | Make a workflow that gives a role, and one that starts when somebody gets that role | Give the role by hand: the second one starts. Let the first one give it: the second one doesn't |
| 35a | Make a workflow that starts with **A poll ends** and posts the winner and the votes. Start a poll by hand, vote with both accounts, and end it | The message has the winner and the right number of votes, and nobody's name. Do it again with a tie: the first of the two is the winner, and **It's a tie** is yes. End one more while the bot is off, and start the bot: the message comes within a few minutes |
| 35b | Make a workflow that starts with **Someone joins a voice channel**, set to a lobby, and one with **Someone leaves a voice channel** for the same lobby. Join the lobby, and leave the channel you got | Each one starts once. Being moved into your own channel starts nothing extra |
| 36 | Make a workflow with a Discord forum post and an event | A new post in the forum with its tags, and an event with the right time |
| 37 | Send a text with `@everyone` in it through a workflow, without choosing a ping | The text is there, and nobody gets a ping |

**On a phone, and leaving**

| # | Do this | You should see |
|---|---|---|
| 38 | Do steps 11 and 12 on a phone with the Discord app | The same. When Discord opens another browser, the page says to start again from there, and that works |
| 39 | In Discord, kick the bot from the server | After a reload the server says **Bot removed** on the dashboard. Adding it again brings your settings back |
| 40 | Withdraw the invite in web-admin while a ticket is open | The server is **Ended**. No new ticket can be opened, and the open one can still be closed |
| 41 | Invite the account again. Then press **Danger zone → Remove the bot** on the dashboard | The server goes on with the same settings. After **Remove the bot** it leaves and takes back the roles it gave |
| 42 | Press **Danger zone → Delete this server's data** | The server is gone from the dashboard and from web-admin |

### 8. The first streamers

- [ ] Everything works on staging **and** on production.
- [ ] Invite one streamer you know well. Look every day at Sentry and at **Discord → Streamer servers** for problems.
- [ ] After a few good days, invite the next ones.

### 9. Later

- [ ] Discord wants to review an app that uses these two intents once more than 10,000 different people can see it, over all its servers together. The owner of the app then gets 90 days to apply, and does it again every year. Write down now what we use them for: Server Members for welcome, roles and invites, Message Content for saving tickets and for the server log. Chat commands don't need it: in Discord they are slash commands.

## Going back

**One thing is wrong, but our own server works?** Then don't go back. [Turn off](#turning-it-off) one server, or everything for streamers. That takes a minute, and our own server keeps working.

**The new version itself is broken?** [Going back](./going-back.md) has the steps for every release. The migrations only add things and let more through, so the old apps run on the new database, and it stays as it is. Extra for this feature, in this order:

1. **Turn it off everywhere first** ([how](#turning-it-off)). The old bot doesn't know about streamers' servers.
2. Bring back discord-bot and web-admin together. If a saved message has a fold-out, the old bot can't publish it.
3. The slash commands can stay. In a streamer's server they get no useful answer from the old bot. Did a command of our own server change since the old version? Then run this in the container of the old bot. It only touches our own server, because `DISCORD_GUILD_ID` is set there:

   ```bash
   bun run src/scripts/deploy-commands.ts
   ```

   Does the app still have a `DOPPLER_TOKEN` in Dokploy? Then put `doppler run --` in front.
4. Do you go back for longer than a few days? Then have the bot leave each streamer's server first, with **Have the bot leave** in web-admin, while the new version still runs.
5. The settings of streamers stay in the database. Nothing is cleaned up while the old rest-api runs, so don't stay on it for weeks: the periods above are a promise.

**Going forward again:** release the new version, run the slash commands step of [part 5](#5-release-in-this-order) again, and then [turn it on](#turning-it-off).
