# The Discord bot in streamers' servers

For the team that builds, runs and supports it. Streamers who are invited can put the StreamWizard bot in their own Discord server. It posts when they go live, shares clips and recaps, gives roles to viewers from Twitch, welcomes people, keeps numbers in channel names, copies the Twitch schedule, tracks invite links, and runs tickets and temporary voice channels. Their workflows can also use it.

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
| `max_commands` | 10 | account |

The database holds them (`discord limit reached: <column>`). `max_commands` counts the workflows that are on, and is held when one is saved or switched on (error `WF412`, also for a name that is taken). The dashboard reads the same table, so a new number shows up there by itself.

**To change one,** add a migration that updates the row. Don't do it by hand on staging or production. A lower number deletes nothing: who is over it keeps what they have and can't add more. Lobbies for voice channels are the exception, the ones over the limit stop and say so.

Our own server has no limits.

## What we keep

Settings stay until the streamer changes them. The rest has a period, and [section 1.3 of the privacy runbook](./compliance-workflows.md#13-automatic-deletion-of-old-rows) has the full list. In short:

| What | How long |
|---|---|
| Posts we made (alerts, clips, recaps, messages from workflows) | 90 days |
| Tickets, with their files | 12 months after they close |
| A role we took off again | 7 days |
| A role that waits for somebody | 30 days for a reward nobody claimed, the days set in the workflow, or 180 days after somebody left the server |
| Which link somebody came in through | As long as the server is with us. When they leave, we empty their Discord id |
| A viewer's linked Twitch and Discord account | Until they unlink or delete their account |

What deletes everything about a server:

| What happens | Then |
|---|---|
| The bot is removed, or leaves after 14 days | Settings and data stay 30 days, in case it's added again. Then everything goes, ticket files first |
| **Delete this server's data** on the dashboard | The bot leaves and everything goes at once |
| The streamer deletes their account | The same, for all their servers |

The job `discord-clean-up` in rest-api does this once a day. A server that staff turned off stays on the list of turned-off servers after all of that.

## How the parts talk

Work between apps goes through the database: one app saves a row, another picks it up within seconds or minutes. So nothing is lost when an app is down for a moment. The bot is called directly only for what somebody is waiting for.

| Part | Does |
|---|---|
| **web-streamwizard** `/dashboard/discord`, `/discord/link` | Adding the bot, all settings, removing the bot. The second one is where viewers connect their Twitch account, and undo it |
| **web-admin** `/discord/servers` | Invites, every server with its problems, turning one off |
| **discord-bot** `src/modules/` | What needs a live connection: buttons, commands, welcome, tickets, voice, timed messages, counting invites, noticing that it was added or kicked |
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

**Channels and messages** (alerts, clips, recap, messages, welcome)

| Code | What to do |
|---|---|
| `missing_permission` | Give the bot View Channel, Send Messages and Embed Links in that channel. A message with a picture also needs Attach Files |
| `channel_gone` | The channel was deleted. Pick another one |
| `no_channel`, `no_message` | Pick a channel, or write the welcome message |
| `message_refused` | Discord didn't take the message. For alerts, clips and recaps it's in Sentry, and ours to fix. For a message they made themselves: check its links and pictures, and save it again |
| `not_sent` | Discord didn't answer in time, so one post is missing. The next one goes out as usual |
| `design` | A timed message can't be sent as it's saved. The text says why. Open it, fix that and save it |
| `ping_role_gone`, `ping_not_allowed` | Pick another role to ping, or give the bot the permission to mention all roles |
| `folder_gone` | The clip folder of the rule is gone. Pick another one |
| `clip_sync_off` | Automatic clip sync is off, so new clips only show up after a sync by hand. Turn it on in the settings |

**Roles** (live role, Twitch roles, join role, buttons)

| Code | What to do |
|---|---|
| `role_too_high` | In Discord, under Roles, drag the bot's role above the role it should give |
| `bot_cannot_manage_roles` | Give the bot Manage Roles |
| `role_gone`, `no_role_chosen` | Pick a role |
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
| `panel_gone`, `panel_empty`, `panel_unreadable` | Publish the panel again. An empty one needs a category first |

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
| `missing_manage_server` | Without Manage Server Discord doesn't tell us how often a link was used. The page has a button that asks for it |
| `missing_manage_channels` | Give the bot Manage Channels. Without it the bot isn't told when a link is deleted, and can miss who came in through it |

### A workflow doesn't start from Discord

Look at the workflow's history first. A line there says why it was skipped.

| What they see | What it is |
|---|---|
| "That didn't go through. Try again in a minute." after a command or a button | The bot can't reach the Redis of the workflow engine. In Sentry it's in the project of the bot, tagged `workflows.intake`, once an hour. The rest of the bot works. Somebody who joined or got a role in that time doesn't start anything later |
| "This command isn't switched on right now." | The workflow was switched off or deleted. The command goes away by itself |
| "This button doesn't do anything right now." | No workflow that is on starts with a button of that name, and no run waits for it |
| Their command isn't in Discord at all | More commands on than the plan allows (the oldest ones stay), or one of the problem codes above. When no streamer has theirs: the bot runs without `REDIS_URL` |
| Nothing after somebody got a role | A role that a workflow, a Twitch role or a role button gave starts nothing on purpose. Neither does one that was given while the bot was offline |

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

Once per environment, staging first. Each environment has its own app at Discord.

### 1. Before the release

- [ ] The owner approved the new privacy policy, and it goes live with this release.
- [ ] Nobody has the plan `discord_bot_invite` yet (web-admin, **Discord → Streamer servers**).
- [ ] The app at Discord has a link to our privacy policy and terms (**General Information**).

### 2. Discord developer portal

- [ ] **Bot → Public Bot**: on. Without it only the owner of the app can add the bot.
- [ ] **Bot → Requires OAuth2 Code Grant**: on. The bot then only joins when we finish the visit, so somebody without an invite can't add it with a link of their own.
- [ ] **Bot → Privileged Gateway Intents**: Server Members and Message Content on, Presence off.
- [ ] **OAuth2 → Redirects**: add these three, each after the site's own address (`NEXT_PUBLIC_BASE_URL`). Keep the ones that are there. The list comes from `DISCORD_FLOWS` in `apps/web-streamwizard/src/server/discord/oauth/flows.ts`.

  | Path | For |
  |---|---|
  | `/auth/callback/discord/install` | Adding the bot |
  | `/auth/callback/discord/viewer-link` | A viewer connects Twitch |
  | `/auth/callback/discord/viewer-unlink` | A viewer disconnects it |
- [ ] The people who own the app at Discord have two-factor login on.

### 3. Settings

In Doppler, per app. Look at every line, also the ones that should be there already:

| App | Setting | Value |
|---|---|---|
| discord-bot | `DISCORD_GUILD_ID` | Our own server. In production the bot doesn't start without it |
| discord-bot | `REDIS_URL` | The Redis of the workflow engine, the same value as in rest-api. Without it the bot runs, but nothing in Discord starts a workflow. **New** |
| discord-bot | `DISCORD_BOT_SERVICE_JWKS` | Add the public key of web-streamwizard next to the one of web-admin |
| web-streamwizard | `DISCORD_BOT_INTERNAL_URL` | The bot's internal address, the same as in web-admin. **New** |
| web-streamwizard | `WS_SERVICE_SIGNING_JWK` | Should be there. The key above is its public half |
| web-streamwizard | `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID` | Should be there, the app doesn't start without them. All four belong to the Discord app and the server of this environment |
| workflow-engine | `DISCORD_BOT_TOKEN` | The bot's token. **New** |
| web-admin | `DISCORD_BOT_INTERNAL_URL`, `WS_SERVICE_SIGNING_JWK` | Should be there. Turning off a server only works with the signed token, not with the old `DISCORD_BOT_INTERNAL_SECRET` |
| rest-api | `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID` | Should be there. Without the token the jobs above don't run |
| rest-api, web-streamwizard, web-admin | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ASSETS_BUCKET` | Should be there. Needed to delete ticket files |

- [ ] The public key of web-streamwizard is already in ws-server's `WS_SERVICE_JWKS`, in the entry with `"svc": "web-streamwizard"`. Copy that entry into the `keys` list of the bot's `DISCORD_BOT_SERVICE_JWKS`. No new key is needed.
- [ ] Give the bot the network of the workflow engine, the same way as rest-api: steps 4 and 5 of [Workflow engine](./dokploy-deploy.md#workflow-engine). Name both networks, because this replaces the default.
- [ ] web-streamwizard can reach the bot over the internal network. The bot's port is never public.

### 4. Release, in this order

- [ ] **Database migrations** (`supabase/migrations/20270227*`). CI does this.
- [ ] **workflow-engine**
- [ ] **discord-bot, rest-api, streamwizard-bot and web-admin.** Bring out the bot and web-admin together: an older bot can't read a message with a fold-out.
- [ ] **web-streamwizard**
- [ ] **Slash commands**, once. In a shell in the new bot container:

  ```bash
  doppler run -- bun run src/scripts/deploy-commands.ts
  ```

  Only the commands that work in a direct message are registered for everybody: `/link`, `/clips`, `/ping` and `/status`. The bot sets the rest itself, per server. Do this before the first invite, or every command shows up in the streamer's server.
- [ ] After the merge, copy the changed lines of [`infra/dokploy/watch-paths.txt`](../infra/dokploy/watch-paths.txt) into Dokploy.

### 5. Look before you invite anybody

- [ ] The bot is online in our own server, and tickets, voice channels and `/clips` work as before.
- [ ] The jobs of [the list above](#how-the-parts-talk) run (web-admin, API page).
- [ ] An account without an invite has no **Discord bot** in its menu, and `/dashboard/discord` says it's invite only.

### 6. First test, in a private server

Use a test server with nobody else in it, a StreamWizard account of your own, and a second Discord account as the viewer.

- [ ] Invite the account. **Discord bot** shows up in its menu.
- [ ] Add the bot. You come back to the page of that server, and the server is in web-admin as **Active**.
- [ ] Switch on alerts with a test channel and go live. The post comes, changes with your title, and ends after the stream.
- [ ] Take Send Messages away from the bot in that channel. The problem shows on the page and in web-admin. Give it back, and it goes away with the next post.
- [ ] Link the second account as a viewer and give it a role for followers. Unlink, and the role comes off.
- [ ] Open and close a ticket. Join the voice lobby, get a channel, leave, and it's gone.
- [ ] Join with the second account through an invite link. It counts for that link.
- [ ] Run a workflow with a Discord message in it.
- [ ] Switch on a workflow that starts with a slash command. The command shows up in the server within a minute; use it with the second account, and the run is in the workflow's history.
- [ ] Switch on a workflow that starts when somebody gets a role, and give the second account that role by hand. It starts. When a workflow gives that role, it doesn't.
- [ ] **Turn off for this server** in web-admin. The bot leaves, and you can't add it again until you allow it.
- [ ] Allow it, add the bot, and your settings are still there.
- [ ] Add the bot to a server with a link you made yourself, without the dashboard. It doesn't join, or it leaves again.
- [ ] **Remove the bot**, then **Delete this server's data**. The server is gone from the dashboard and from web-admin.

Do this on staging and again on production. Then invite the first streamer, and look at Sentry and at their problems for a few days before the next one.

### 7. Later

- [ ] Discord wants to review an app that uses these two intents once more than 10,000 different people can see it, over all its servers together. The owner of the app then gets 90 days to apply, and does it again every year. Write down now what we use them for: Server Members for welcome, roles and invites, Message Content for saving tickets.

## Going back

[Going back](./going-back.md) has the general steps. The migrations only add things and let more through, so the old apps run on the new database. Extra for this feature:

1. **First stop it everywhere** ([above](#turning-it-off)). The old bot doesn't know about streamers' servers.
2. Bring back the bot and web-admin together. If a saved message has a fold-out, the old bot can't publish it.
3. Set the slash commands of the old version again, in a shell in its container:

   ```bash
   doppler run -- env -u DISCORD_GUILD_ID bun run src/scripts/deploy-commands.ts
   ```

   They then show in streamers' servers too, and get no useful answer there. If you go back for longer than a few days, have the bot leave each server first.
4. The settings of streamers stay in the database. Nothing is cleaned up while the old rest-api runs, so don't stay on it for weeks: the periods above are a promise.
