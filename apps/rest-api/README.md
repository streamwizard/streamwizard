# rest-api

The StreamWizard API. Twitch, our own servers and some background jobs all go through here. Built with [Hono](https://hono.dev) on [Bun](https://bun.sh).

## What it does

- **Twitch webhooks:** Twitch tells us here when a stream starts or stops.
- **Clips:** keeps the clips of every channel up to date.
- **Servers:** cloud OBS and ingest servers report here and get their settings.
- **Jobs:** viewer counts, backups, clean-ups and more, on a timer.

## Key routes

- `GET /health`: the liveness check for monitoring.
- `POST /webhooks/twitch/eventsub`: entry point for all Twitch events.
- `/webhooks/proxmox`: notifications from the backup servers. Off (404) unless backup monitoring and its secret are set.
- `/webhooks/posthog`: email unsubscribes from PostHog, saved as the user's marketing choice. Off (404) unless its secret is set.
- `POST /api/clips/sync`: manually trigger a clip sync.
- `GET /api/clips/sync-status`: current sync status.
- `/internal/backups`: backup state for web-admin's `/backups` page. Server-to-server only: web-admin signs a 60-second service token (`@repo/service-token`, scope `backups`, audience `rest-api`) per request, checked against the public keys in `SERVICE_PUBLIC_KEYS` or the older `REST_API_SERVICE_JWKS`. Without either (or, until the follow-up release, the old `REST_API_INTERNAL_SECRET`) the routes answer 404.
- `/internal/jobs`: which background jobs run in this process and which settings an off one needs, for web-admin's API page. Same auth, scope `jobs`. Names only, never a value.
- `/internal/auto-switcher`: what the auto scene switcher needs (settings per user, OBS commands on the user's running cloud OBS, switch reports for chat notices and the event log). Server-to-server only: a 60-second service token of `obs-auto-switcher` (scope `auto-switcher`, audience `rest-api`), checked against the same keys; without any the routes answer 404. The JSON both sides speak is pinned by the fixtures in `crates/switcher/tests/fixtures/contract/`, which the tests of both sides read.
- `/api/cms-drafts`: an admin's AI agent lists and reads posts, has a text checked, adds a draft that waits for a read (at most 50 waiting per key) and proposes changes to a post (at most 50 open ones per key). The key comes from web-admin (Content, AI agents). 60 writes an hour and 120 requests a minute per key. Nothing here can publish, change or delete a post, and neither can the database role behind it. Guide: `docs/cms-agents.md`.
- `/api/auto-switcher`: the signed-in user's own switcher for the phone app (`GET /`, `PUT /place`, `PUT /frozen-time`, `PUT` and `DELETE /hold`), 30 reads and 30 writes a minute per user.
- `/api/ingest-nodes`: what a stream server calls with its node API key: claim itself, report its address and version (`PATCH /me`), open, check and end sessions, and send stats. `GET /live-sessions/:session_id` and `GET /plugin-sessions/:session_id` give it the session of a phone or an OBS plugin, `POST /srt-passphrase` a stream key's SRT passphrase, and `POST /sessions/:id/privacy-scene` puts the owner's running cloud OBS on one scene. A stream ends only on a 404 with `"revoked": true`; a database error is a 500 and the stream goes on. The rules are in `.claude/rules/architecture/auth-and-security.md`, "Ingest nodes".
- `/api/obs-plugin`: the StreamWizard plugin in OBS opens, renews and ends its session here (`POST /sessions`, `/sessions/:id/renew`, `/sessions/:id/end`) and lists the streams it can show (`GET /feeds`: id and name, never a key). It signs in with its plugin token (`Authorization: Bearer swlp_...`), one per OBS. The status tells the plugin what to do: 401 means the token is dead and it stops asking, 403 means the account has no access right now, 404 on a renewal means stop renewing (the plugin uses the session until it runs out and then opens a new one), and after a 429 or a 5xx it tries again. So when we can't read the database the answer is a 500, never a 401, 403 or 404.
- `POST` and `DELETE /api/obs-nodes/instances/:id/plugin-token`: obs-instance-manager gets a plugin token for every Cloud OBS container it builds, and revokes it when the instance is stopped. A new token ends the one before it and its sessions. After a container that exits by itself the token stays until the next start or stop. Deleting the instance deletes it, and revoking the node's key in web-admin ends the tokens of all its instances.
- `GET /api/account`: whether the signed-in user has connected Twitch on the website, for the phone app: `{ web_setup }`. A failed read is a 500, never `false`.
- `DELETE /api/account`: deletes the signed-in user's account, for the phone app, with the same steps as the website (`docs/compliance-workflows.md`, 1). The account comes from the access token only. Answers 204 when it's gone, up to 90 seconds later; 5 tries per user in 15 minutes, and 30 `GET` a minute.
- `/api/live`: the signed-in user's streams with the StreamWizard Live phone app. Every answer has `Cache-Control: no-store`, and a call over its limit gets 429 with `Retry-After`. See [StreamWizard Live](#streamwizard-live).
- `POST /api/live/diagnostics`: the diagnostics a signed-in user sends from the StreamWizard Live app (`docs/live/dev/diagnostics-upload-contract.md`).

At the start the log has one line per background job: `[name] active`, or `[name] off: needs ...` with the settings that are missing. web-admin shows the same list at the bottom of its API page.

EventSub notifications go through `src/modules/eventsub/registry.ts`, which dispatches to typed handlers in `src/modules/eventsub/handlers/`. All database access goes through `@repo/supabase/queries/*`; every Helix call goes through `@repo/twitch-api`.

What happens when handling an event fails:

- The webhook answers 503, so Twitch delivers the same message again, in two cases: we couldn't look up whose channel it is (nothing ran yet), or the handler is registered with `retryOnFailure`. Only a handler that is safe to run twice gets that option. `user.authorization.revoke` has it.
- Every handler gets `happenedBy`, the time Twitch first sent the event, which stays the same when the message comes again. `user.authorization.revoke` leaves an account alone that was signed in to after it, and `stream.offline` leaves a stream alone that started after it.
- `stream.online`, `stream.offline` and `channel.update` run after the answer to Twitch, so Twitch never repeats them. The viewer-count poller ends a stream itself when `stream.offline` never came or couldn't read or clear the live row: after three rounds without the stream on Twitch (10 to 15 minutes), or as soon as Twitch lists another stream.
- `user.authorization.revoke` (a user disconnected us on Twitch) deletes nothing. It asks Twitch whether the login is really gone and records the disconnect; `src/modules/accounts/twitch-disconnects.ts` emails the user and deletes the account 7 days later, unless they sign in again. See `docs/compliance-workflows.md`, 1.4.
- The subscriptions about the app itself, not one channel (`APP_SUBSCRIPTIONS` in `@repo/twitch-eventsub`), are created here at start and checked every hour: `src/modules/eventsub/app-subscriptions.ts`.
- The subscriptions of each channel are created when the streamer signs in. Every 6 hours `src/modules/eventsub/channel-subscriptions.ts` creates the ones Twitch no longer has. It skips banned accounts and channels that disconnected us, and it is off without `TWITCH_CONDUIT_ID`.
- When Twitch revokes a subscription because our webhook failed too often, `src/modules/eventsub/revoked-subscription.ts` creates it again, with retries for about an hour.

## Layout

```
src/
  index.ts        starts the process: env, Sentry handlers, Bun.serve, background jobs, shutdown
  app.ts          createApp(): middleware chain in order, then each module's routes
  routes/         legacy handlers (EventSub webhook, clip sync, backups), mounted from app.ts
  env.ts          parses process.env against schemas/env.ts once at boot (legacy location)
  sentry.ts       preloaded before index.ts
  schemas/        legacy: env and Proxmox webhook schemas
  middleware/     HTTP middleware: user auth, OBS/ingest node auth, AI agent keys, Twitch signature check, raw body, security/
  lib/            generic helpers (R2, ws-server, limits, reports that repeat, Tailscale keys, node field schemas, node token JWKS), and what every job and shutdown is built on: interval-job.ts, background-work.ts, shutdown.ts
  jobs/           standalone background loops (asset reconciler, CMS scheduler, token validator, plan changes, inactive and banned accounts)
  modules/
    accounts/     routes.ts (is it set up, the user's own deletion), delete-account.ts (its steps, wired), and the rules of the jobs that delete accounts
    analytics-retention/ deletes PostHog profiles nobody used for 12 months
    auto-switcher/ routes.ts (service), user-routes.ts (signed-in user), configs, OBS commands, switch reports, chat notices
    background-jobs/ routes.ts (`/internal/jobs`)
    backups/      PBS/PVE poller, cache, store, config
    cms/          the check and publishing of a scheduled post that is due, cleanup of blog and guide images (uploads that were never finished, files that were replaced) and of ended preview links, content-stats/ (how posts are read), monthly message about old posts
    cms-drafts/   the API for an admin's AI agent: routes.ts, schemas.ts, drafts.ts (what it can do), new-draft.ts (from its text to a draft), proposals.ts (a change to a post), store.ts (the database)
    discord-live/ go-live posts, live role, and a sweeper for each that repairs what an event missed
    discord-servers/ jobs for the Discord servers of streamers: alerts/, clips/, recap/, roles/, schedule/, stats/, cleanup/
    discord-tickets/ purged-files.ts (image copies of tickets whose conversation was purged)
    email-preferences/ routes.ts (PostHog unsubscribes), saves the choice
    eventsub/     routes.ts (webhook mount), handler registry, handlers/
    obs-nodes/
      routes.ts   every /api/obs-nodes route, /instances included
      schemas.ts  bodies an OBS node sends
      storage-credentials.ts  MinIO STS policies and credential cache
      node/       node-level domain code (claim, me, reconcile, plan limits, users, shared storage)
      instances/  domain code for one of the node's instances (CRUD, secrets, events, storage, stream key), create token, plan sweep
    ingest-nodes/ routes.ts, schemas.ts, domain code (claim, me, sessions, live-sessions, plugin-sessions, lookup-limits, privacy-scene, session-stats, ws-token)
    live-diagnostics/ routes.ts, checks and stores a diagnostics bundle, deletes old ones
    live-sessions/ routes.ts (`/api/live`), sessions.ts (open, renew, end, keys), cloud-obs*.ts (state, start, the socket's address), reset-latency.ts, and what every StreamWizard Live route shares: who has access, the regions and which ingest node a session gets, session ids and secrets, the delay, minimum app and plugin builds, failed calls as metrics
    obs-plugin/   the StreamWizard plugin in OBS: routes.ts, its token, who a call belongs to and how often it may call (authorize.ts), sessions, which ingest node it uses (node.ts), feeds
    streams/      routes.ts (clip sync mount), clip sync, hiding clips that were deleted on Twitch (gone-clips.ts), viewer-count poller, stream video lookup
    social-stats/ jobs.ts (6-hourly sync of our own social channel stats), youtube/ (client, schemas, sync)
    secrets/      moves stored secrets onto the current token key
    workflows/    intake.ts (stream.online and stream.offline start workflows)
  scripts/        reencrypt-secrets.ts (`bun run reencrypt-secrets`)
  dev/            helpers for your own computer only (local-plugin-token.ts)
```

The target layout is in [backend-services.md](../../.claude/rules/architecture/backend-services.md): a module's `routes.ts` reads and parses the request, calls plain domain functions (no Hono `Context`), and shapes the response. Zod schemas for a module's input live in its `schemas.ts`; Twitch EventSub schemas come from the shared `@repo/schemas` package. Tests sit next to the file they cover.

## Jobs and shutdown

`index.ts` has one `jobs` list. Everything on it starts at boot (the log says `[<name>] active`) and is stopped on SIGTERM or SIGINT. Jobs are made with `createIntervalJob()`, which never runs two passes of the same job at once.

A deploy sends SIGTERM. rest-api then stops taking requests, clears the timers, and waits up to 5 seconds for open requests, running passes and background work (EventSub handlers that go on after Twitch has its answer, clip syncs, viewer count rounds). A pass that works through a list ends after the item it is on, and a clip sync ends after its page and is marked failed, so the user can start it again. What is still running after 5 seconds is cut off and reported to Sentry as `shutdown.unfinished`, with the names of the jobs and the work. A `stream.online` handler can wait almost two minutes for Twitch to list the stream, so it is the one most likely to show up there. Its event is kept in `broadcaster_live_status`: the next process handles it at its start, or, when it was already running, in the `pending-online` job a few minutes later.

The whole shutdown stays under 10 seconds, after which Docker kills a container that has no other stop grace period.

## Cloud OBS storage sweep

`modules/obs-nodes/storage-sweeper.ts` deletes `obs-configs/` and `obs-media/` folders that have no `obs_instances` row, once a day (first pass 5 minutes after boot). It judges them by this environment's own database, so it is off unless `OBS_STORAGE_SWEEP_ENABLED` is `true`. Set that on the deployment itself, never in a Doppler config another environment reads, and only where the bucket holds no other environment's instances. When it runs, the log says `[obs-storage-sweeper] active`.

## Scheduled posts

`modules/cms/scheduler.ts` publishes scheduled blog posts, guides and challenges, every 30 seconds, oldest first and at most 20 per tick. `modules/cms/due-posts.ts` handles one post: it reads it, runs the publish checks of `@repo/cms` on it (the ones behind web-admin's *Publish now*), and calls `cms_finish_scheduled` with the version it checked. A post that was saved in between isn't touched; the next tick checks the new version.

It also puts planned updates to live posts on the site. What it checks and publishes then is the version that was stored when the update was planned (`modules/cms/due-version.ts`), and `cms_finish_scheduled` gets the id of that version. Saving the draft in between doesn't matter. First publishes go before updates of the same time. An update that was due while rest-api was down goes live once it is back.

| What happened | What the post does |
|---------------|--------------------|
| The checks pass, or only warn | Goes live |
| Something blocks publishing | Back to a draft, or for an update: cancelled, and the post stays live as it was. What the checks found is in `cms_schedule_failures.problems`. The editor's banner and the Discord message name it |
| A lookup failed, or the checks took over 10 seconds | Stays scheduled, next try after 1, 2, 4 and 4 minutes. The fifth failure turns it back into a draft, or cancels the update |
| A newer web-admin wrote it (`too_new`) | The same tries, so a deploy of rest-api can catch up |

`NEXT_PUBLIC_BASE_URL` has to be the same as web-admin's: the checks recognise full links to our own posts by it.

## Unfinished image uploads

`modules/cms/unfinished-uploads.ts` cleans up blog and guide images whose upload was started in web-admin and never confirmed. Every hour (first pass 2 minutes after boot) it takes at most 100 uploads that started more than a day ago: `cms_claim_unfinished_uploads` marks the `cms_assets` rows `removing`, so they can't be confirmed any more, then the file goes and the row last. A file that couldn't be deleted keeps its row and is tried again the next hour. Finished images, and images that a post, revision or author points at, are never claimed. It needs the four `R2_*` variables; when it runs, the log says `[cms-unfinished-uploads] active`, and a run that removed something logs how many.

It doesn't look for files under `cms/` without a row. The key doesn't say which environment a file belongs to, so one database can't tell that a file is nobody's.

## Replaced image files

`modules/cms/replaced-files.ts` deletes the old file of a blog or guide image that got another file in web-admin, 30 days after the replacement. Until then cached pages, share cards and open editors can still load it. Every hour (first pass 4 minutes after boot) it takes at most 100 files from `cms_replaced_files`; `cms_replaced_files_to_delete` leaves out a file that an image or a live post still uses. The file goes first and its row last, so a file that couldn't be deleted is tried again. It needs the four `R2_*` variables and logs like the one above, as `[cms-replaced-files]`. Both share `modules/cms/file-sweeper.ts`.

## Discord servers of streamers: go-live alerts

These need `DISCORD_BOT_TOKEN` and never post in StreamWizard's own server (`DISCORD_GUILD_ID`), which has its own posts in `modules/discord-live`. The code is in `modules/discord-servers/alerts/`. A post gets its row in the database before it is sent, so two processes never send the same one.

- **`stream.online`, `channel.update` and `stream.offline`** post, change and end the alerts of a channel with a StreamWizard account right away, through `modules/discord-servers/stream-events.ts`. That also tells the live role and the recap. Nothing of ours waits for it.
- **`[discord-alerts]`**, every minute: asks Twitch who is live among all channels that servers follow, 100 per request. For a channel without an account this is all there is. A stream is announced up to an hour after its start. It is over when it is missing from three answers in a row; for somebody with an account their own login is asked too, because Twitch keeps some streams out of its lists. An answer that didn't come counts for nothing.
- **`[discord-alert-posts]`**, every 20 seconds: sends a post that didn't get through again, with the same nonce, for 3 minutes, and writes the endings.
- **`[discord-alert-names]`**, once a day: the current name, login and picture of every followed channel.

A stream that is back within 10 minutes goes on in the same message without a second ping. That is why a post that is deleted at the end first says that the stream is over, and goes 12 minutes later. The post shows the category's cover at first, the stream's own picture 5 minutes after the start, and a new one every 10 minutes: each is an edit in every server, and all of them share the bot's one limit. When Discord says that the bot may not post in a channel, nothing is asked of that channel for 15 minutes. The alert that got the refusal and one that comes up in that time both wait, and go out after the 15 minutes if the stream is still on. What a streamer has to fix goes in `discord_server_problems`, where the dashboard shows it.

## Discord servers of streamers: clips and recaps

These need `DISCORD_BOT_TOKEN`. A post gets its row in the database before it is sent, so two processes never send the same one, and one that didn't get through is sent again with the same nonce for 3 minutes. What a streamer has to fix goes in `discord_server_problems`, where the dashboard shows it.

- **`[discord-clips]`**, every minute: the clips each rule still has to post, oldest first and at most 5 per rule. All new clips, or the ones put in a folder, from when the rule was made or changed and never older than 7 days. Twitch is asked first whether a clip is still there. A deleted one is skipped; when Twitch doesn't answer, the clips wait.
- **`[discord-clip-views]`**, every 10 minutes: new view counts for the clips that are only short of a rule's minimum.
- **`[discord-recaps]`**, every minute: the recaps that are due. `modules/discord-servers/recap/stream-hooks.ts` writes down when, at the start and end of a stream: 22 minutes after the end, so a stream that is back within about 20 minutes gets one recap about all its parts. The numbers come from the same functions as the end credits and the stream page. One we don't know is left out, and a stream we know nothing about gets no recap.

## Discord servers of streamers: roles

These need `DISCORD_BOT_TOKEN` and never work in StreamWizard's own server (`DISCORD_GUILD_ID`), which has its own live role in `modules/discord-live`. Who should have which role is in `discord_role_grants`. Only the second job below changes roles in Discord; everything else, the bot and the workflows included, asks for a role by writing a row.

- **`[discord-server-live-roles]`**, every minute: makes the live roles match who is live. `stream.online` and `stream.offline` ask for the role and end it right away; this job repairs what they missed.
- **`[discord-role-grants]`**, every 20 seconds: puts roles on and takes them off, at most one change per second per server. A role somebody already had is never taken off. Before every change it checks again whether the bot may give that role.
- **`[discord-viewer-checks]`**, every 20 seconds: asks Twitch whether linked viewers still follow, sub, moderate or are a VIP. Each viewer about every 17 minutes, at most 100 per channel per pass, so it takes 309 of the 800 points a minute that Twitch gives a channel's token. No answer changes nothing. A rule for a tier is for exactly that tier; a rule without one is for every sub.
- **`[discord-role-checks]`**, every minute: looks at the roles a streamer picked, each server every 15 minutes, or every 2 while something is wrong.

A role that can't be given waits 15 minutes and is tried again. Why it waits is in `discord_server_problems`, where the dashboard shows it. After 300 refusals by Discord within 10 minutes the role jobs stop asking until that number drops, because Discord blocks an address that gets 10,000.

## Discord servers of streamers: schedule, statistics and the end of a server

These need `DISCORD_BOT_TOKEN` and never work in StreamWizard's own server (`DISCORD_GUILD_ID`). What a streamer has to fix goes in `discord_server_problems`, where the dashboard shows it.

- **`[discord-schedule]`**, every 10 minutes: the streams on the Twitch schedule of the next 14 days become events in Discord, at most 25 per server. It changes and deletes only its own events that haven't started. An event that somebody deleted in Discord isn't made again. Off, or a server that ended: the events that are still to come go.
- **`[discord-stats]`**, every 10 minutes: followers, members or live now in the name of a channel, renamed only when it changes.
- **`[discord-clean-up]`**, once a day and 10 minutes after every start: a server whose plan or access ended keeps the bot for 14 days. Then its roles come off, its live posts and tickets are ended, and the bot leaves: at once when nothing was running, else a pass later, and after 16 days in any case. 30 days after the bot left, the job asks Discord whether it really is out and deletes the ticket files and all data of the server. That last step needs the four `R2_*` variables too; without them the data stays and Sentry gets `discord-servers.cleanup-storage`.

## Files of purged Discord tickets

`modules/discord-tickets/purged-files.ts` deletes the image copies of a Discord ticket once the database has purged its conversation, 12 months after it closed (`purge_old_discord_ticket_transcripts`, pg_cron, nightly). The bot keeps those copies under `discord-tickets/<guild id>/<ticket id>/`. Every 6 hours (first pass 7 minutes after boot) it takes at most 100 tickets that are purged and not yet stamped, deletes the ticket's folder and then sets `discord_tickets.transcript_files_purged_at`. A folder that couldn't be deleted leaves the ticket unstamped, so the next pass tries again. It needs the four `R2_*` variables; when it runs, the log says `[discord-ticket-files] active`, and a pass that did something logs how much.

## Ended preview links

`modules/cms/ended-preview-links.ts` deletes blog and guide preview links that no longer work, once a day (first pass 3 minutes after boot): the editor's own a day after they ended, shared ones after 30 days. Until then the page behind a shared link says it expired or was turned off; after that it's a 404. Always on, no variables. A run that removed something logs how many.

## Empty drafts

`modules/cms/empty-drafts.ts` moves blog, guide and challenge drafts nobody put anything in to the trash, once an hour (first pass 4 minutes after boot, at most 100 per pass), when they weren't touched for a day. The database decides, with the draft locked (`cms_is_empty_draft`): a title, text, a section, an image, any setting, a kept version with content, a comment, a review, a schedule or a preview link that still works keeps a draft. Nothing is deleted: they can be restored from the trash, and then have another day. Always on, no variables. A run that moved something logs the ids. It doesn't write a `content.trashed` event.

## How posts are read

`modules/cms/content-stats/` counts once a day (first pass 4 minutes after boot) how every post that is or was on the site was read, and overwrites its row in `cms_content_stats`. web-admin reads only that table. Two HogQL queries (`client.ts`) read the `content_*` events of the last 30 days, the same days as "Last 30 days" in PostHog:

| Column | What |
|--------|------|
| `views` | `content_viewed` events, the same number a PostHog insight on that event filtered on `content_id` shows |
| `readers` | People per day: somebody who comes back the next day counts again, because a visitor who declined cookies gets a new id every day |
| `finished` | Readers who got to 75% of the text or further |
| `read_seconds` | The median of the seconds a reader had the page in view |
| `top_links` | The five most clicked links in the text; other sites by host only |

Only totals leave PostHog, never a row about one reader. Visitors who declined cookies are counted (PostHog's cookieless mode, which has to be on in the project). Visitors who haven't answered the cookie banner and browsers that block tracking aren't. Our own visits count too.

Both queries have to succeed before anything is written. After a failed run the old numbers stay, web-admin shows when they were counted, and Sentry gets a `cms-content-stats.run` error.

After a count that worked, `modules/cms/old-posts.ts` looks for live posts that were opened in those 30 days but not updated for 180 days (a small fix doesn't count as an update), and queues one log channel message (`content.outdated`) with the ten most read. `cms_report_old_posts` keeps that to one a month, also across restarts. A month without old posts has no message. Turn it off, or give it its own channel, in web-admin under Discord, Logs.

All of it is off, with one line in the log, unless these are set:

| Variable | What |
|----------|------|
| `POSTHOG_PROJECT_ID` | The PostHog project the site's events go to |
| `POSTHOG_READ_API_KEY` | Personal API key with only the `query:read` scope, limited to that project (secret). Not the project secret key of `POSTHOG_MESSAGING_API_KEY` |
| `POSTHOG_API_HOST` | Optional, default `https://eu.posthog.com` |

## Old analytics

`modules/analytics-retention/` deletes the profiles in PostHog that nobody used for 12 months, with their events and recordings: what section 5 of the privacy policy promises. Any event counts as use, except the ones that happen to an account (`plan_changed`, `account_deleted`, and PostHog's own about emails it sent). Once a day, first pass 10 minutes after boot. PostHog can't bring a profile back, so a run is careful:

- It counts first and logs it: `[analytics-retention] 3 of 2140 profiles weren't used for 12 months`.
- When more than 20 profiles and more than a quarter of all of them look unused, it deletes nothing and reports `analytics-retention.run` to Sentry. That is never a normal day, so look in PostHog first. If the number is right (the job was off for long), delete that backlog by hand; the job goes on once it is below a quarter.
- It asks our own database when it last saw each account (`account_last_activity`), and keeps the ones seen in those 12 months.
- It deletes in steps of 20, at most 100 a run, and stops at the first step that fails. The rest waits for the next day.

It is off, with one line in the log, unless both are set:

| Variable | What |
|----------|------|
| `POSTHOG_PROJECT_ID` | The PostHog project the profiles are in |
| `POSTHOG_DELETE_API_KEY` | Personal API key with the scopes `query:read` and `person:write`, limited to that project (secret). It turns the job on by itself: set it on the production deployment itself, never where staging can read it, because only production's database knows production's accounts |
| `POSTHOG_API_HOST` | Optional, default `https://eu.posthog.com` |

To see the number before turning it on, run this in PostHog's SQL editor:

```sql
SELECT count() FROM persons WHERE created_at < now() - INTERVAL 12 MONTH
  AND id NOT IN (
    SELECT person_id FROM events WHERE timestamp >= now() - INTERVAL 12 MONTH
      AND NOT (event IN ('plan_changed', 'account_deleted') OR startsWith(event, '$workflows_'))
  )
```

Two things are PostHog's own settings, not this job: recordings go after 30 days, and events of visitors without a profile stay as long as the PostHog plan keeps events.

## Plan changes

`jobs/plan-changes.ts` sends one `plan_changed` event to PostHog for every plan that started, changed or ended: every 5 minutes, first pass a minute after boot. `take_plan_changes()` in the database compares the plans that run now with what was told last time (`reported_plans`) and hands out each difference once, also with two servers. That covers a grant or a change in web-admin, a payment provider, and an end date that passed. It only runs where events are sent (staging and production).

## Inactive accounts

`jobs/inactive-accounts.ts` (rules in `modules/accounts/inactivity-sweep.ts`) warns accounts without activity for 24 months by email and deletes them at least 30 days after PostHog accepted that email. Every 6 hours, first pass 5 minutes after boot, at most 25 deletions per run. Accounts with a paid or admin-granted plan, or without an email address, are left alone. Right before each deletion the database checks again that the warning was sent, the 30 days have passed and the account is still inactive.

It is off unless the switch and both PostHog variables are set:

| Variable | What |
|----------|------|
| `INACTIVE_ACCOUNT_DELETION_ENABLED` | `true` turns the job on. Set it on the production deployment itself, never where staging can read it |
| `POSTHOG_PROJECT_ID` | PostHog project the email is sent from |
| `POSTHOG_MESSAGING_API_KEY` | Project secret API key with `transactional_email:write` (secret) |
| `POSTHOG_API_HOST` | Optional, default `https://eu.posthog.com` |
| `WEB_APP_URL` | Optional, default `https://streamwizard.org`; the sign-in link in the email |

PostHog needs a verified sending domain, or it refuses email to anyone outside our organization. To stop the job, remove `INACTIVE_ACCOUNT_DELETION_ENABLED` and restart rest-api. When it runs, the log says `[inactive-accounts] active`.

## Banned accounts

`jobs/banned-accounts.ts` (rules in `modules/accounts/banned-account-purge.ts`) deletes permanently banned accounts 90 days after the ban was recorded in `banned_accounts`. Bans from before that table existed get their 90 days from the migration that added it. Every 6 hours, first pass 5 minutes after boot, at most 25 deletions per run. Right before each deletion the database checks again that the ban still stands. An account with a Cloud OBS instance still up is skipped, reported to Sentry and tried again on the next run. Only the ban record stays: Twitch id, Discord id, reason and dates, and the provider and id of each sign-in identity the account had (`banned_identities`).

It is off unless `BANNED_ACCOUNT_DELETION_ENABLED` is `true`. Set it on the production deployment itself, never where staging can read it. To stop the job, remove it and restart rest-api. When it runs, the log says `[banned-accounts] active`.

## Social stats sync

`modules/social-stats/` pulls StreamWizard's **own** YouTube channel stats into Supabase every 6 hours (first pass 2 minutes after boot). It is off unless all three variables are set:

| Variable | What |
|----------|------|
| `YOUTUBE_CLIENT_ID` | OAuth client id from the company Google Cloud project (secret) |
| `YOUTUBE_CLIENT_SECRET` | Its client secret (secret) |
| `YOUTUBE_REFRESH_TOKEN` | Refresh token for the Google account that owns the channel, scopes `youtube.readonly` and `yt-analytics.readonly` (secret) |

What lands where:

| Table | One row per | From |
|-------|-------------|------|
| `social_channel_snapshots` | channel per day the sync ran | Data API totals: subscribers, lifetime views, video count |
| `social_channel_days` | channel per day | Analytics API: views, watch minutes, average view duration, subscribers gained and lost, likes, comments, shares. The last 28 days are re-pulled every pass (YouTube revises them); the first pass backfills 365 days |
| `social_traffic_days` | channel per day per traffic source | Analytics API: views and watch minutes per `insightTrafficSourceType` (search, suggested, Shorts feed, ...) |
| `social_posts` | video | title, publish time, duration, URL |
| `social_post_snapshots` | video per day the sync ran | lifetime views, likes, comments |

The tables are service role only; the PostHog warehouse reads the matching `analytics.social_*` views (numbers and ids, no titles). Instagram and TikTok go in as more sub-folders next to `youtube/`, writing the same tables with their own `platform`.

If Google refuses the refresh token, Sentry gets a `social-stats.sync` error saying so: make a new token (below) and replace `YOUTUBE_REFRESH_TOKEN`.

### Getting the credentials

Done once, signed in as the Google account that owns (or manages) the StreamWizard YouTube channel.

1. **Project:** in the [Google Cloud console](https://console.cloud.google.com/), create a project (for example `streamwizard-social-stats`).
2. **APIs:** under *APIs & Services → Library*, enable **YouTube Data API v3** and **YouTube Analytics API**.
3. **Consent screen:** under *Google Auth Platform → Branding / Audience*, set it up as **External**, add your own address as the support and developer contact, and add the scopes `https://www.googleapis.com/auth/youtube.readonly` and `https://www.googleapis.com/auth/yt-analytics.readonly`. Then on *Audience* press **Publish app** (to *In production*). In *Testing* mode Google expires refresh tokens after 7 days. You don't need Google's verification for this: only you sign in, you just click past the "Google hasn't verified this app" warning.
4. **OAuth client:** under *Clients*, create an OAuth client of type **Web application**, with authorized redirect URI `https://developers.google.com/oauthplayground`. Keep the client id and secret for step 6.
5. **Refresh token:** open the [OAuth 2.0 Playground](https://developers.google.com/oauthplayground), click the gear icon, tick **Use your own OAuth credentials** and enter the client id and secret. In *Step 1* type both scopes above into the box, press **Authorize APIs**, sign in and pick the StreamWizard channel (if it is a Brand Account, choose that one, not your personal channel). In *Step 2* press **Exchange authorization code for tokens** and copy the **refresh token**.
6. **Secrets:** add `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` and `YOUTUBE_REFRESH_TOKEN` to the settings of rest-api in production. Where staging reads them too, it fills its own database, which is harmless. Add them to `/rest-api` of dev in Infisical only if you want to test locally. Never paste them in chat, a ticket or a PR. Restart rest-api; the log says `[social-stats] active`, and two minutes later `[social-stats] youtube: N videos, ...`.

## Backups, unsubscribes and workflows

| Variable | What |
|----------|------|
| `PBS_URL`, `PBS_NAMESPACE`, `PBS_TOKEN_ID`, `PBS_TOKEN_SECRET` | The backup server (production only). Without all four the backup poller doesn't start and `/internal/backups` answers 404. The token is read-only |
| `PBS_DATASTORE` | Optional, default `nas-backups` |
| `PBS_FINGERPRINT` | Optional: the SHA-256 fingerprint of the backup server's own certificate. Only that certificate is accepted then (see `packages/proxmox/README.md`) |
| `PVE_HOSTS` | The Proxmox hosts as a JSON array, read by `modules/backups/config.ts`. The fields are in `packages/proxmox/README.md` |
| `BACKUP_POLL_SECONDS` | How often the poller runs on its own, default 6 hours. A webhook also starts a poll |
| `BACKUP_WEBHOOK_SECRET` | What the Proxmox webhooks send in `X-Proxmox-Webhook-Token` (secret). Unset: the receiver is off |
| `POSTHOG_WEBHOOK_SECRET` | What PostHog sends with an email unsubscribe (secret). Unset: the receiver is off |
| `REDIS_URL` | The workflow engine's Redis. Unset: stream start and stop start no workflows |

## StreamWizard Live

What the phone app and the OBS plugin get when they open a session. Every setting is optional and none is a secret. A value that doesn't fit stops the start instead of being adjusted. Unset or empty is the default.

The addresses normally come from the database: every ingest node that is linked and ready and has an active region and a phone port, plus a plugin address for the OBS plugin. Those four are the columns `region_id`, `live_port`, `plugin_host` and `plugin_port` of `ingest_nodes`. web-admin has no fields for them yet, so fill them in by hand in the database, and the regions in `ingest_regions` too.

The two address lists are only for as long as no such node takes new streams, for example on your own computer. That is also the case when every node is in maintenance, and a server in a list then still gets new streams. So empty both lists once the nodes are in the database.

| Variable | Default | What |
|----------|---------|------|
| `LIVE_INGEST_ENDPOINTS` | none | Where the phone sends its stream when the database has no node for it: a JSON array of `{"host": "ingest.example.com", "port": 7000}`, at most 32. `host` is a hostname or an IP address and nothing else: no `udp://`, port or brackets. Without a node and without this, opening a session answers 503 |
| `LIVE_LATENCY_MS` | `2000` | Delay of a session whose app doesn't ask for one, in ms. 800 to 5000, and not above `LIVE_MAX_LATENCY_MS` |
| `LIVE_MAX_LATENCY_MS` | `5000` | The highest delay a session gets, in ms, also when it grows by itself. 800 to 10000. Go above 5000 only when every ingest node takes it |
| `LIVE_SESSION_LIFETIME_S` | `86400` | How long a phone's session lasts after it was opened or renewed, in seconds. 60 to 86400 |
| `LIVE_PLUGIN_INGEST_ENDPOINTS` | none | The same list for the OBS plugin, with the node's plugin port, at most 8 |
| `LIVE_PLUGIN_LATENCY_MS` | `300` | Delay of a plugin session, in ms. 100 to 2000 |
| `LIVE_PLUGIN_SESSION_LIFETIME_S` | `86400` | How long a plugin session lasts, in seconds. 60 to 86400 |
| `LIVE_MIN_APP_VERSION` | none | The oldest Android app that may open a session, `x.y.z`. An older one gets 426 and asks the streamer to update |
| `LIVE_PLUGIN_MIN_VERSION` | none | The same for the OBS plugin |

`TOKEN_ENCRYPTION_KEY` encrypts the secret of every session, and `NODE_TOKEN_SIGNING_JWK` is what lets the app start and steer Cloud OBS. Without it those two routes answer 503 `not_configured` and the rest keeps working.

The routes under `/api/live`, for the signed-in user (`src/modules/live-sessions/routes.ts`). Phones keep an old version of the app for a long time: fields and codes can be added, not renamed or removed.

| Route | What | Limit a minute |
|-------|------|----------------|
| `POST /sessions` | Opens a session for one of the account's stream keys, named by id (`stream_key_id`). Without one it takes the only active key, or answers 422 `no_key` or `key_required`. Also takes `region`, `latency_ms` and `latency_max_ms` | 10 per user, 5 per key, 30 per address. A key that isn't the account's: 10 per user and 20 per address in 10 minutes. An account without a plan gets the same answer, and counts for itself only |
| `POST /sessions/:session_id/renew` | The same session for one more lifetime. 404 means it's over and the app opens a new one | 10 |
| `POST /sessions/:session_id/end` | Ends it, 204. Also when it had ended already | 30 |
| `GET /keys` | The active stream keys by id and name | 30 |
| `GET /regions` | The regions to pick from, each with an address to ping | 30 |
| `GET /cloud-obs` | `running`, `starting`, `off` or `none` | 30 |
| `POST /cloud-obs/start` | Starts the stopped Cloud OBS: 202, and the app follows it with `GET /cloud-obs` | 5 |
| `POST /cloud-obs/session` | The address of a WebSocket to the running Cloud OBS, with a ticket for one connection | 30 |
| `POST /ingest-sessions/reset-latency` | "Reset delay" on the dashboard, for all of the user's running streams | 10 |

A failed database read is a 500 (503 for a start), never a 403 or 404, so a phone tries again instead of giving up. The same goes for Cloud OBS when what comes back isn't the node's own answer, such as a page of the tunnel in front of it: that is reported, and the app gets a 503 for a start and a 502 for a session.

### A plugin token on your own computer

A Cloud OBS gets its plugin token by itself. To test the plugin in an OBS of your own, make a token in your local Supabase, from `apps/rest-api`:

```sh
bun run local-plugin-token create --user <name or email> --out <file>
bun run local-plugin-token list --user <name or email>
bun run local-plugin-token revoke --instance <instance id>
```

The token is shown once, or written to the file with `--out`; only its hash is stored. The settings come from `.env.swirl-local`. The script stops before it reads anything unless `NODE_ENV` is `development` and `SUPABASE_URL` is plain http on localhost, 127.0.0.1 or ::1.

## Good to know

Twitch webhooks are off on your computer, because Twitch only sends them to HTTPS addresses. So `POST /webhooks/twitch/eventsub` doesn't exist locally. Events over a WebSocket ([`packages/twitch-eventsub`](../../packages/twitch-eventsub)) work everywhere.

## Run it

It needs more keys than the other apps. All of them are in [`src/schemas/env.ts`](./src/schemas/env.ts). On the team, with Infisical, in the main folder:

```bash
bun dev --filter=@repo/rest-api
```

It answers on `http://localhost:8080`. Set `PORT` to change that.
