# StreamWizard — GDPR compliance workflows

Internal runbook for fulfilling data subject requests, especially **Right to Erasure** (GDPR Art. 17). Target response window: **30 days** from verified request.

Identifiers you will need:

| System | Primary identifier |
|--------|-------------------|
| Supabase Auth / DB | `user.id` (UUID) |
| Twitch | `integrations_twitch.twitch_user_id` |
| PostHog | `distinct_id` = Supabase `user.id` (after login) |
| Sentry | `user.id` tag / user context on events |

---

## 1. Self-service deletion (preferred)

Users signed in to StreamWizard can delete their account at:

**Dashboard → Settings → Account → Delete my account**

In the StreamWizard Live app it is **Settings → Account → Delete account**.

Every deletion runs the same steps, from `packages/supabase/src/queries/accounts/deletion.ts`. Three apps start it, each with its own credentials for Twitch, Discord, the nodes and R2:

- web-streamwizard, for the user's own deletion (`apps/web-streamwizard/src/actions/auth/delete-account.ts`).
- web-admin, for **Delete account** on a user's page (`apps/web-admin/src/lib/users/account-deletion.ts`).
- rest-api, for the user's own deletion in the phone app (`DELETE /api/account`, `apps/rest-api/src/modules/accounts/routes.ts`) and for the jobs in 1.1, 1.2 and 1.4 (`apps/rest-api/src/modules/accounts/delete-account.ts`).

The steps:

1. Delete the Discord ticket attachments from R2: what they posted, and the files from their ticket forms, which the bot posted. A form stays theirs when staff hand the ticket to somebody else (`discord_tickets.form_discord_user_id`). This covers both their Discord accounts (see below). For every Discord server they added our bot to, delete the folder with the files of all its tickets (`discord-tickets/<guild id>/`). This must run before step 7, which clears the only list of them.
2. Revoke the Twitch token and delete the channel's EventSub subscriptions.
3. Remove the Verified Member role in our Discord server.
4. Take off the roles the bot gave in the Discord servers they added it to, as many as it can in a short time, and make the bot leave those servers. An app without the bot's token can't, and reports this step as failed.
5. Destroy every Cloud OBS instance on its node (`DELETE /instances/:id` with an `instances:delete` node token; web-admin uses `DELETE /admin/instances/:id` with an `admin:instances` token): container, local config and the instance's `obs-configs/` and `obs-media/` folders. This must run while the `obs_instances` rows exist.
6. Delete `assets/<user id>/` (media library) from R2, and `<user id>/` from the Supabase storage bucket `live-diagnostics` (the diagnostics they sent from the StreamWizard Live app).
7. `public.delete_user_data_by_user_id(p_user_id, p_reason, p_actor_user_id)` removes the application rows, including the media library's, their Discord servers with everything in them and what we know about their Discord accounts, and anonymises ticket history (SECURITY DEFINER, service role only). In the tickets they opened it also deletes the form answers and empties what the bot posted, because the ticket card repeats the form; replies staff sent from the dashboard stay. When staff handed the ticket to somebody else, the form (subject, description, answers and files) goes with the person the ticket was opened for, and the new opener takes only their own messages and feedback along (`anonymise_discord_tickets`). It finds the account by its user id, so an account without a Twitch link is cleared the same way. Current body: the latest `CREATE OR REPLACE FUNCTION public.delete_user_data_by_user_id` in `supabase/migrations/`. `public.delete_user_data(p_twitch_user_id, ...)` looks the account up by its Twitch id and calls it.
8. `auth.admin.deleteUser(userId)` removes `auth.users`; the remaining tables cascade from it.
9. Close the user's ws-server sockets.
10. Refresh the public workflow library on the site: the workflows they shared went with the sign-in account.
11. Send `account_deleted` to PostHog, which takes the email and the name off the person (section 3). web-admin needs `POSTHOG_KEY` for this.

**Someone can have two Discord accounts with us:** the one on their profile (`integrations_discord`), and the one they linked to their Twitch account to get roles in streamers' servers (`discord_viewer_links`). `public.discord_accounts_of_user(p_user_id)` gives both, and the deletion and the data export both use it. A linked account that is on somebody else's profile is part of that other account, so here only the link goes. For each of the two:

- Our own server: tickets, activity, voice and settings changes, as in step 7.
- Other streamers' servers: the link, where they are a member, and the roles they have or wait for. The bot takes the roles it gave off again. How they joined still counts, without who it was.
- A server of another account that they added the bot to stops until its owner adds the bot again. We no longer know who added it, so there is nobody whose rights we can check.

What still holds a Discord id after that: a role that has to come off (`discord_role_grants`, gone 7 days after it is off, or with the rest of a server that the bot has left, and `discord_live_roles`), their choice not to be counted (`discord_activity_opt_outs`), a ban, the activity log until its own rows go (1.3), and the history of other streamers' workflows that ran because of them (`workflow_runs`, `trigger_event`), for the history period of that streamer's plan (1.3). `supabase/tests/database/account_deletion_discord_accounts.test.sql` searches the whole database for both ids after a deletion and fails for any other table.

Comments on the blog and guides (`reader_comments`), the reports someone made and their posting limits go with the account in step 7, visible, waiting or hidden. The Discord message about a waiting or reported comment names the post only, not the reader or the text, so nothing is left there.

The admin log (`admin_actions`) isn't touched. It says which admin did what in web-admin, for which account and when, for a year (1.3), so that a reset authenticator, a ban or an opened Cloud OBS can still be looked up when the account is gone (accountability and security, GDPR Art. 5(2) and 32). Of the account it holds the UUID and nothing else: no name, email address, password or typed text. The activity log (`platform_events`, with the `user.deleted` event) still ties that UUID to a Twitch account until its own rows go (1.3). The user's data export has the rows about them (`admin_actions` in the JSON), without the admin's id.

Steps 1 to 6 and 9 to 11 are best-effort. One that fails is tried twice more within a few seconds (a node gets one more try) and then reported to Sentry as `accounts.delete: <step>`; web-admin also shows the admin which ones failed, including when a later step stops the deletion. One exception: for an admin and for the jobs, a failure in step 1 stops the deletion before anything else happens, because they can run it again.

A deletion that stopped can be run again. If step 7 worked and step 8 didn't, the next run only removes the sign-in account and doesn't log `user.deleted` twice: step 7 does nothing for an account whose rows are already gone. The user's own page and an admin's Delete account dialog both say what is left and finish it with the same button. After leaving the web-admin page there is no profile to open any more: delete the user under Authentication in Supabase, and delete the PostHog person by hand (section 3), because step 11 didn't run. Leftovers are swept: rest-api's hourly asset reconciler removes media with no row a week after its upload at the earliest (see 2.3 for what it leaves alone), its hourly `live-diagnostics-retention` job removes diagnostics files with no row an hour after their upload at the earliest, and its daily Cloud OBS storage sweep (`modules/obs-nodes/storage-sweeper.ts`) removes instance folders with no `obs_instances` row (only where `OBS_STORAGE_SWEEP_ENABLED` is `true`). A node that was down removes the container and the local config itself, a day after it is back.

Migrations reach staging and production through CI on merge (see `.claude/rules/architecture/database.md`); never apply them by hand.

### 1.1 Automatic deletion of inactive accounts

rest-api deletes accounts with no activity for 24 months (storage limitation, GDPR Art. 5(1)(e)). Activity is the latest of sign-up, sign-in, a dashboard session refresh, a Twitch stream start and a stream sent to an ingest key (`account_last_activity()` in SQL). The job (`apps/rest-api/src/jobs/inactive-accounts.ts`, rules in `modules/accounts/inactivity-sweep.ts`) runs every 6 hours:

1. 30 days before the due date it sends a warning email through PostHog's transactional email API. The warning in `account_inactivity_warnings` counts only once PostHog accepted the email (`sent_at`), and the 30 days start there. A failed send is tried again on the next run.
2. Activity after the warning clears it (`clear_stale_inactivity_warnings()`), and so does getting a plan.
3. Once the due date and the 30-day notice have both passed, `inactive_account_is_due()` checks the warning, the notice and the activity once more, and then it runs the steps above (`apps/rest-api/src/modules/accounts/delete-account.ts`). The `user.deleted` event carries reason `inactive`.

Never warned and never deleted: accounts with a paid or admin-granted plan (`account_has_plan()`), and accounts without an email address.

At most 25 deletions per run; a hit cap is reported to Sentry. The job is off unless `INACTIVE_ACCOUNT_DELETION_ENABLED` is `true` on the rest-api deployment and `POSTHOG_PROJECT_ID` and `POSTHOG_MESSAGING_API_KEY` (scope `transactional_email:write`) are set.

### 1.2 Automatic deletion of banned accounts

rest-api deletes a permanently banned account 90 days after the ban was recorded (`banned_accounts.purge_due_at`); bans from before that table existed get their 90 days from the migration that added it. The job (`apps/rest-api/src/jobs/banned-accounts.ts`) runs every 6 hours with the same clean-up as in 1.1, and asks `banned_account_is_due()` right before each deletion whether the ban still stands. The `user.deleted` event carries reason `admin`. What stays is the ban record: Twitch id, Discord id, reason and dates, plus the provider and id of every sign-in identity the account had (`banned_identities`, filled by the database when the ban is recorded), so none of them can sign up again. Lifting a ban removes the record and its identities; deleting the account does not. A ban stops the user's Cloud OBS and turns their ingest keys off right away; lifting it turns the keys back on when they still have a plan. The node's plan sweep, every 5 minutes, also stops a banned user's instances, which covers one that was still starting. An account with a Cloud OBS instance still up is skipped, reported to Sentry and tried again on the next run.

At most 25 deletions per run. The job is off unless `BANNED_ACCOUNT_DELETION_ENABLED` is `true` on the rest-api deployment.

### 1.3 Automatic deletion of old rows

The database deletes logs, ingest history and feedback after a fixed period (`purge_data_past_retention()`, pg_cron, every 15 minutes, at most 5000 rows per table per run, oldest first). The privacy policy (section 5) names the same periods; change both together.

| Data | Period | Counts from |
|------|--------|-------------|
| `twitch_asset_cache` (public Twitch profiles, badges, emotes) | 1 day | when the copy expired |
| `discord_role_marks` (roles our bot just changed, so it knows its own changes) | 1 day | the change |
| `discord_invite_links`, a link that stopped working and brought nobody in | 1 day | when it stopped working |
| `discord_role_grants`, a role that is off again | 7 days | when it ended |
| `discord_role_grants`, a role that waits for somebody | the last moment they can get it: 30 days for a reward that isn't claimed, the number of days in the workflow for one from a workflow, 180 days when somebody who had it left the server. One that ends by itself goes at its end | the redemption, the workflow step, or when they left |
| `twitch_event_messages` (ids of handled Twitch messages, no user data; own job, `purge_twitch_event_messages()`, hourly) | 1 day | when it was received |
| `ingest_sessions.remote_ip` (cleared, the row stays) | 30 days | end of the session, or its start without one |
| `ingest_session_stats` | 30 days | when it was recorded |
| `system_events` | 30 days | when it was created |
| `discord_schedule_events` | 30 days | start of the stream it announces |
| `platform_events`, delivered or skipped | 30 days | when it was created |
| `platform_events`, failed | 90 days | when it was created |
| `platform_events`, pending | not deleted while pending; one that can't be posted becomes failed after 12 attempts | |
| `ingest_sessions` | 90 days | end of the session, or its start without one |
| `stream_events` | 180 days | when it was created |
| `alert_events` | 90 days | when it was created |
| `backup_events` | 90 days | when it was received |
| `discord_alert_posts`, `discord_clip_posts`, `discord_recap_posts`, `discord_workflow_messages` (what the bot posted in streamers' servers) | 90 days | when it was created |
| `discord_settings_audit` | 1 year | when it was created |
| `admin_actions` | 1 year | when it was created |
| `feedback` | 1 year | when it was sent |
| `obs_beta_feedback` | 1 year | when it was sent, or a draft's last change |
| `setup_blocker_responses.details` (cleared, the row stays) | 1 year | when it was answered |
| `live_diagnostics` with its files in the storage bucket `live-diagnostics` (own job in rest-api, `modules/live-diagnostics/retention.ts`, hourly) | 30 days | when it was sent |
| `irl_geo_track` (own job, `purge-irl-geo-track`, nightly; nothing writes it at the moment) | 30 days | when it was saved |
| `live_sessions` (the row holds the phone's IP address; own job, `purge_live_retention()`, every 15 minutes) | 30 days | when the session expired |
| `obs_plugin_instances.last_ip` (cleared, the row stays; same job) | 30 days | when the plugin was last used, or added when it never was |
| `plugin_sessions` (own job, `purge_old_plugin_sessions()`, nightly) | 7 days | when it ended, was revoked or expired |
| `viewer_states` (values a workflow keeps per viewer; own job in workflow-engine, daily) | 1 year | the last change |
| `workflow_runs`, finished, with their steps (own job in workflow-engine, `purge_expired_workflow_runs()`, daily) | the history period of the owner's plan | when the run finished |

Message text in `platform_events` goes after 30 days whatever the status (`purge_platform_event_message_text()`), and so does the text viewers typed in `stream_events` (`purge_stream_event_text()`). PostHog's copy of `ingest_sessions` (section 3.1) is a full refresh, so it also holds 90 days.

How busy a streamer's Discord server is has its own job (`purge_discord_analytics()`, pg_cron, hourly, at most 20000 rows per table per run). These tables hold totals only, no member ids: `discord_analytics_hours` goes after 90 days, `discord_analytics_days`, `discord_analytics_channel_days`, `discord_analytics_emoji_days` and `discord_analytics_streams` after 24 months, and `discord_analytics_batches` (ids of what was saved, so nothing counts twice) after 2 days. Switching it off stops the counting and keeps the totals. When it starts, the bot reads the messages of the 30 days before once and saves them as the same totals; `discord_analytics_history` has one row per server that says how far that is, without anything about members, and stays as long as the server's data. The same job deletes `discord_daily_activity` of streamers' servers after 90 days. Those rows are per member, and only there when the streamer counts per member. They also go when the streamer switches that off.

Discord tickets have their own job (`purge_old_discord_ticket_transcripts()`, pg_cron, nightly). 12 months after a ticket closed it deletes the messages, the timeline, the form answers and the added members, and clears the subject, the description, the linked message, the close reason, the feedback comment, who asked to close it, who opened it and whose form it was. What stays: the number, category, product, priority, the dates, how it closed, the rating and the staff who claimed and closed it. The image copies in R2 (`discord-tickets/<guild id>/<ticket id>/`) follow within 6 hours: rest-api (`modules/discord-tickets/purged-files.ts`) deletes the ticket's folder and stamps `discord_tickets.transcript_files_purged_at`. A purged ticket without that stamp still has files in the bucket; the job needs the `R2_*` variables on the rest-api deployment.

What a streamer set up for their Discord server stays until they change it, delete their account or lose the server: when their plan or their rights there have ended for 14 days the bot leaves, and 30 days after it left everything about the server goes, ticket files included (rest-api, `modules/discord-servers/cleanup/`, daily).

In our own Discord server the same job deletes a member's activity counts and voice sessions (`discord_daily_activity`, `discord_voice_sessions`) after 13 months. Their member number (`discord_guild_members`) has no period. All three go earlier when the member leaves the server, runs `/privacy delete` or deletes their account. The bot looks for people who left while it was away when it starts and every 6 hours after that (`modules/privacy/leavers.ts`), and deletes nothing when Discord's member list isn't complete.

A member's birthday (`discord_birthdays`: Discord id, day and month, never a year) has no period. It goes when they remove it, run `/privacy delete`, leave the server or delete their account, and with the rest of a server that the bot has left. It stays when the streamer switches birthdays off, so they can switch them on again. `discord_birthday_posts` has one row per server and kind that says when the last message went out, without anything about members.

An ingest session that nobody ends is ended by `close_stale_ingest_sessions()` (pg_cron, every 5 minutes): after 1 hour without stats when its node was deleted or did send stats of other sessions, else after 24 hours without stats. A node that starts again ends what it left open right away. Its end is its last stats row, or its start without one, and the periods above count from there.

### 1.4 Automatic deletion after a Twitch disconnect

Someone who disconnects StreamWizard on Twitch (Settings → Connections) has 7 days to come back:

1. Twitch sends `user.authorization.revoke` to rest-api (`modules/eventsub/handlers/user-authorization-revoke.ts`). rest-api asks Twitch whether the user's login is really gone. If it still works, or they signed in since, the event is ignored. If not, the disconnect is recorded in `twitch_disconnects`. When either check can't be made the webhook answers 503 and Twitch sends the event again. Nothing is deleted here.
2. The job (`apps/rest-api/src/modules/accounts/twitch-disconnects.ts`, rules in `modules/accounts/twitch-disconnect-sweep.ts`) runs every hour. It sends an email through PostHog's transactional email API; the 7 days start when PostHog accepted it.
3. Any sign-in after the disconnect drops the row and keeps the account.
4. After the 7 days the job checks the sign-in and asks Twitch once more, and then runs the steps above, minus the Twitch steps. The `user.deleted` event carries reason `twitch_revoked`. A deletion that stops halfway is tried again on the next run: the row goes only with the sign-in account.

Never deleted this way: an account without an email address. At most 25 deletions per run; a hit cap is reported to Sentry. The job is off unless `POSTHOG_PROJECT_ID` and `POSTHOG_MESSAGING_API_KEY` are set, and then nobody is deleted after a disconnect.

The Twitch subscription for this event is one for the whole app. rest-api creates it at start and checks it every hour (`modules/eventsub/app-subscriptions.ts`); web-admin's `/eventsub` page lists the type as missing when it isn't there.

### 1.5 Automatic deletion of old analytics

rest-api deletes a PostHog profile, with its events and recordings, 12 months after it was last used (`apps/rest-api/src/modules/analytics-retention/`, once a day, at most 100 per run). It uses the call from section 3 and does the same for the profile of an account that was deleted: that one stays, without email address and name, until its 12 months are over. An account our own database saw in those 12 months is kept. How a run guards itself, and what to do when it stops, is in the rest-api README ("Old analytics").

The job is off unless `POSTHOG_PROJECT_ID` and `POSTHOG_DELETE_API_KEY` (scopes `query:read` and `person:write`) are set on the production rest-api deployment. web-admin's API page shows whether it is on, and so for every other job on this page.

What PostHog does itself: session recordings go after 30 days (project settings, Replay), and events without a profile, of visitors who never signed in, stay as long as the PostHog plan keeps events.

### 1.6 Download my data (Art. 15 and 20)

**Dashboard → Settings → Account → Download my data** gives an account holder their data as one JSON file. The tables are listed in `packages/supabase/src/queries/users/data-export-tables.ts`, with the ones left out and why. `sign_in` comes from Supabase Auth: the address, and per sign-in method what Twitch or Discord told us (name, account id, picture, email address). Discord rows are found by both their Discord accounts (section 1), and by the Discord servers they added our bot to (owner `server`): how those are set up and what the bot posted there, without who else is in them. Tokens and keys are never in the file; it names the ones that exist. Someone can ask for it three times in ten minutes (`apps/web-streamwizard/src/actions/auth/request-data.ts`).

---

## 2. Manual erasure

Use when the user emails `j.vanderwit@amrio.nl`, cannot access the app, or self-service fails. Run the steps in the order of section 1: anything that needs the user's rows (Cloud OBS, R2 keys, Discord ids) goes before `delete_user_data_by_user_id`.

### 2.1 Look up the user

```sql
-- By email (auth schema)
SELECT id, email, created_at FROM auth.users WHERE email ILIKE '%user@example.com%';

-- By Twitch login
SELECT user_id, twitch_user_id, twitch_username
FROM public.integrations_twitch
WHERE twitch_username ILIKE '%channelname%';

-- Discord accounts (one or two), Discord servers with our bot, Cloud OBS instances
SELECT public.discord_accounts_of_user('<uuid>');
SELECT guild_id, name, removed_at FROM public.discord_servers WHERE user_id = '<uuid>';
SELECT id, node_id, status FROM public.obs_instances WHERE user_id = '<uuid>';
```

Record: `user_id` (UUID), `twitch_user_id`, the Discord ids, the server ids, the instance ids.

### 2.2 Cloud OBS

For each instance, open its node (or the instance itself) under **OBS** in web-admin and remove the instance. That runs the same teardown on the node as self-service: it removes the container, the local config and the instance's storage folders. If the node is offline, go on: once the rows are gone, the daily storage sweep in rest-api removes the folders (only where `OBS_STORAGE_SWEEP_ENABLED` is `true`; elsewhere delete them by hand), and the node's own sweep removes the container and the local config a day after it is back.

### 2.3 R2 files

With the R2 credentials of the environment (any S3 client):

- Media library: delete every object under `assets/<user id>/`.
- Discord ticket attachments: the keys are in `discord_ticket_messages.attachments` for rows where `author_discord_id = '<discord id>'`, and for rows with `author_is_bot` in tickets where `form_discord_user_id = '<discord id>'`. Look for each of their Discord ids, and delete those objects before step 2.4, which clears the column.
- Tickets in the Discord servers they added our bot to: delete every object under `discord-tickets/<guild id>/`, for each server.

Then make the bot leave those servers, for the ones where `removed_at` is empty: after 2.4 we no longer know them.

The hourly asset reconciler (`apps/rest-api/src/jobs/asset-reconciler.ts`) also removes files with no `user_assets` row, a week after their upload at the earliest. It only touches files whose path names its own environment (`assets/<user id>/<environment>/...`). Older files have no environment in their path: it never removes those, so delete them here. When more than a few percent of the files have no row, it deletes nothing and reports to Sentry (`asset-reconciler.too-many-orphans`): look for a wrong or older database before anything else.

The diagnostics someone sent from the StreamWizard Live app aren't in R2 but in the Supabase storage bucket `live-diagnostics`: delete the folder `<user id>/` there. rest-api's hourly job also removes files whose row is gone.

### 2.4 Application data, Discord tables and auth

In the Supabase SQL editor (runs as `postgres`):

```sql
SELECT public.delete_user_data_by_user_id('<uuid>', 'requested');
```

It returns the user's UUID, or NULL when there is no such account or its rows are already gone. It works with or without a Twitch link. Besides the account rows, media library included, it deletes their Discord servers with everything in them, and the rows of both their Discord accounts from `discord_daily_activity`, `discord_voice_sessions`, `discord_guild_members`, `discord_birthdays`, `discord_voice_owner_prefs` and `discord_voice_rename_blocks`, and anonymises their tickets and ticket messages, with the ticket card and the form answers. It also clears what they wrote from the event log (feedback title, ticket text, the subjects of a renamed ticket) and from the timeline of their tickets (feedback comment, renamed subjects), takes their Discord id off the settings changes they made (`discord_settings_audit`), and deletes their ingest stream keys with the sessions and output keys that hang on them. What it does with their roles and links in other streamers' servers is in section 1.

Then delete the auth user: **Dashboard → Authentication → Users → Delete**, or `auth.admin.deleteUser(userId)` with the service role. The Cloud OBS and remaining per-user tables cascade from `auth.users`, and so do clip folders, overlay widgets, widget instances and widget library entries.

**Discord member without a StreamWizard account:** `delete_user_data_by_user_id` needs an account, so run its Discord part by hand. Close any ticket they still have open, then delete their ticket attachments from R2 (2.3): the tickets block below clears the list of them.

Run it as one transaction. The first statement also opts them out of activity counting, like `/privacy delete`, so it doesn't start again:

```sql
BEGIN;

-- Activity
SELECT public.delete_discord_member_activity(guild_id, '<discord id>', true)
FROM public.discord_guild_settings;
DELETE FROM public.discord_daily_activity WHERE user_id = '<discord id>';
DELETE FROM public.discord_voice_sessions WHERE user_id = '<discord id>';
DELETE FROM public.discord_guild_members WHERE user_id = '<discord id>';
DELETE FROM public.discord_birthdays WHERE discord_user_id = '<discord id>';

-- Voice channels: one that is still open keeps its row, without an owner
UPDATE public.discord_voice_channels SET owner_discord_user_id = channel_id WHERE owner_discord_user_id = '<discord id>';
UPDATE public.discord_voice_channels SET banned_user_ids = array_remove(banned_user_ids, '<discord id>')
WHERE '<discord id>' = ANY (banned_user_ids);
UPDATE public.discord_voice_owner_prefs SET banned_user_ids = array_remove(banned_user_ids, '<discord id>')
WHERE '<discord id>' = ANY (banned_user_ids);
DELETE FROM public.discord_voice_owner_prefs WHERE discord_user_id = '<discord id>';
DELETE FROM public.discord_voice_rename_blocks WHERE discord_user_id = '<discord id>';
UPDATE public.discord_voice_rename_blocks
SET blocked_by_discord_user_id = 'deleted', blocked_by_username = 'Deleted user'
WHERE blocked_by_discord_user_id = '<discord id>';

-- Server log: the text of their messages, and what they wrote in tickets
UPDATE public.platform_events
SET payload = public.strip_platform_event_text(payload, ARRAY['content', 'before', 'after'])
WHERE event_type LIKE 'message.%'
  AND payload->>'discord_user_id' = '<discord id>'
  AND NOT (payload ? 'text_purged');
UPDATE public.platform_events
SET payload = public.strip_platform_event_text(payload, ARRAY['title', 'description', 'subject', 'contact', 'comment'])
WHERE payload->>'discord_user_id' = '<discord id>'
  AND payload ?| ARRAY['title', 'description', 'subject', 'contact', 'comment'];
UPDATE public.platform_events
SET payload = public.strip_platform_event_text(payload, ARRAY['from', 'to'])
WHERE payload->>'discord_user_id' = '<discord id>'
  AND event_type = 'ticket.updated'
  AND payload->>'change' = 'renamed'
  AND payload ?| ARRAY['from', 'to'];

-- Tickets: anonymised, not deleted, so staff replies still make sense.
SELECT public.anonymise_discord_tickets(ARRAY['<discord id>']);

-- Settings audit
UPDATE public.discord_settings_audit SET changed_by_discord_id = NULL
WHERE changed_by_discord_id = '<discord id>';

-- Streamers' servers: the link with their Twitch account, and their roles.
-- A role the bot gave still has to come off; its row goes 7 days after that.
SELECT public.unlink_discord_viewer(p_discord_user_id => '<discord id>');
SELECT public.end_discord_role_grants(p_discord_user_id => '<discord id>');
DELETE FROM public.discord_role_grants WHERE state = 'done' AND discord_user_id = '<discord id>';
UPDATE public.discord_role_grants SET twitch_user_id = NULL WHERE discord_user_id = '<discord id>';
DELETE FROM public.discord_role_marks WHERE discord_user_id = '<discord id>';
UPDATE public.discord_invite_joins SET discord_user_id = NULL WHERE discord_user_id = '<discord id>';
UPDATE public.discord_invite_links SET inviter_discord_user_id = NULL WHERE inviter_discord_user_id = '<discord id>';
UPDATE public.discord_servers
SET added_by_discord_user_id = NULL, access_lost_at = COALESCE(access_lost_at, now())
WHERE added_by_discord_user_id = '<discord id>';

COMMIT;
```

Apart from the opt-out, these are the statements of `delete_user_data_by_user_id`, by Discord id. When that function changes, change them too. What stays: the opt-out (their Discord id per server), a role that still has to come off, server log rows with their Discord id and name until the log retention removes them (1.3), and runs of streamers' workflows that they set off (2.6 finds those).

### 2.5 Verify

```sql
SELECT * FROM public.integrations_twitch WHERE user_id = '<uuid>'; -- expect 0 rows
SELECT * FROM auth.users WHERE id = '<uuid>'; -- expect 0 rows
SELECT * FROM public.obs_instances WHERE user_id = '<uuid>'; -- expect 0 rows
SELECT name FROM storage.objects WHERE bucket_id = 'live-diagnostics' AND name LIKE '<uuid>/%'; -- expect 0 rows
SELECT count(*) FROM public.discord_daily_activity WHERE user_id = '<discord id>'; -- expect 0
SELECT count(*) FROM public.discord_birthdays WHERE discord_user_id = '<discord id>'; -- expect 0
SELECT count(*) FROM public.discord_tickets WHERE '<discord id>' IN (opener_discord_user_id, form_discord_user_id); -- expect 0
SELECT count(*) FROM public.discord_ticket_messages WHERE author_discord_id = '<discord id>'; -- expect 0
SELECT count(*) FROM public.discord_viewer_links WHERE discord_user_id = '<discord id>' OR twitch_user_id = '<twitch user id>'; -- expect 0
SELECT state FROM public.discord_role_grants WHERE discord_user_id = '<discord id>' OR twitch_user_id = '<twitch user id>'; -- expect nothing, or only 'take'
SELECT count(*) FROM public.discord_servers WHERE user_id = '<uuid>'; -- expect 0
```

Run the Discord ones for each of their Discord ids.

Somebody with an account can be a viewer in other channels too. For an erasure request, also do section 2.6 with their Twitch user id.

Backups: production backups may retain data until rotation (see Privacy Policy — purge within **3 months** of account closure).

### 2.6 Viewers and Discord members without an account

Viewers (people who chat, follow, subscribe or redeem in a streamer's channel) and Discord members have no StreamWizard account, so the self-service in section 1 can't reach their data. A Discord member can use `/privacy` in every server with our bot, also after its plan ended: it shows what we keep about them there, gives it as a file, deletes their activity counts and their birthday, and stops the counting. Tickets, logged messages and workflow runs are not part of the deletion, and the last two are not in the file. What it covers is one list, `packages/supabase/src/queries/discord/member-data.ts`; a test fails when a table with a member's id isn't in it. For everything else they email us with their Twitch or Discord username. Reply within **30 days**.

1. Find their Twitch user id from the username (Twitch API `GET /helix/users?login=<name>`, or a stream event that names them).
2. Find their rows across channels:

   ```sql
   SELECT id, broadcaster_id, event_type, created_at
   FROM public.stream_events
   WHERE event_data->>'user_id' = '<twitch user id>';
   ```

   Some event types name the viewer in another field (for example a gift's recipient, a raid's `from_broadcaster_user_id`); search those too when the request covers them.

   What set off a workflow is kept with its run, also for a Discord member: their id and name in the server, the names of the roles they had, when they joined, when they made their Discord account and whether they boost. A step that looks a member up keeps the same with the run (`workflow_run_steps`). It goes with the run, after the history period of the streamer's plan (1.3):

   ```sql
   SELECT id, user_id, trigger_event, started_at
   FROM public.workflow_runs
   WHERE trigger_event::text LIKE '%"<twitch user id or discord id>"%';
   ```
   Values a streamer's workflows keep per viewer, like points, also hold the viewer's id and name:

   ```sql
   SELECT user_id, key, viewer_id, viewer_name, value, updated_at
   FROM public.viewer_states
   WHERE viewer_id = '<twitch user id>';
   ```

   For a Discord member, or a viewer who connected Twitch and Discord for roles, also the Discord tables. One id often leads to the other: start with `discord_viewer_links`.

   ```sql
   SELECT * FROM public.discord_viewer_links WHERE discord_user_id = '<discord id>' OR twitch_user_id = '<twitch user id>';
   SELECT * FROM public.discord_role_grants WHERE discord_user_id = '<discord id>' OR twitch_user_id = '<twitch user id>';
   SELECT * FROM public.discord_server_viewers WHERE discord_user_id = '<discord id>';
   SELECT * FROM public.discord_invite_joins WHERE discord_user_id = '<discord id>';
   SELECT * FROM public.discord_guild_members WHERE user_id = '<discord id>';
   SELECT * FROM public.discord_birthdays WHERE discord_user_id = '<discord id>';
   SELECT * FROM public.discord_daily_activity WHERE user_id = '<discord id>';
   SELECT * FROM public.discord_voice_sessions WHERE user_id = '<discord id>';
   SELECT * FROM public.discord_voice_owner_prefs WHERE discord_user_id = '<discord id>';
   SELECT * FROM public.discord_voice_rename_blocks WHERE discord_user_id = '<discord id>';
   SELECT * FROM public.discord_tickets WHERE '<discord id>' IN (opener_discord_user_id, form_discord_user_id);
   SELECT * FROM public.discord_ticket_messages WHERE author_discord_id = '<discord id>';
   SELECT * FROM public.discord_ticket_members WHERE discord_user_id = '<discord id>';
   SELECT * FROM public.platform_events WHERE payload->>'discord_user_id' = '<discord id>';
   ```
3. **Access (Art. 15):** export the rows above as JSON and send them. First take out what is about somebody else: the ids and names of staff and of people they banned from a voice channel.
4. **Erasure (Art. 17) or objection (Art. 21):** delete those rows (`DELETE FROM public.stream_events WHERE id IN (...)`, and the same for `public.workflow_runs`; the steps of a run go with it). Their viewer values go with `DELETE FROM public.viewer_states WHERE viewer_id = '<twitch user id>'`. For a Discord member, delete their ticket attachments from R2 (2.3) and then run the Discord block in 2.4. A member who hasn't opened a ticket needs it too: it also covers their activity, the server log and their roles in streamers' servers. For a viewer with a Twitch account, also end the roles that only know that account:

   ```sql
   SELECT public.unlink_discord_viewer(p_twitch_user_id => '<twitch user id>');
   SELECT public.end_discord_role_grants(p_twitch_user_id => '<twitch user id>');
   DELETE FROM public.discord_role_grants WHERE state = 'done' AND twitch_user_id = '<twitch user id>';
   UPDATE public.discord_role_grants SET twitch_user_id = NULL WHERE twitch_user_id = '<twitch user id>';
   ```
5. Record the request and reply in the support log.

---

## 3. PostHog — delete person & recordings

Project: **EU region** (`eu.i.posthog.com`).

1. Open **PostHog → Persons**.
2. Search by **distinct_id** = Supabase `user.id`.
   - Every account that signed in, synced clips, linked Discord or had an overlay load in OBS since server-side profiles shipped has a person, holding its email (and, once the account answered the marketing email question, that answer). Deleting the account in the app removes the email from it; this step removes the person and its events.
3. Open the person profile → **Delete person**, and make sure the dialog is set to delete their events and session recordings too. Deleting only the person can leave both behind.

**API (automation):**

```bash
# Requires personal API key with project access
export POSTHOG_PERSONAL_API_KEY="phx_..."
export POSTHOG_PROJECT_ID="..."

curl --fail-with-body -X POST "https://eu.posthog.com/api/projects/${POSTHOG_PROJECT_ID}/persons/bulk_delete/" \
  -H "Authorization: Bearer ${POSTHOG_PERSONAL_API_KEY}" \
  -H "Content-Type: application/json" \
  -d "{\"distinct_ids\": [\"${USER_ID}\"], \"delete_events\": true, \"delete_recordings\": true}"
```

`delete_events` and `delete_recordings` are off unless you send them. The key needs the `person:write` scope. The answer is a 202 with `persons_found`: 0 means no person has that id and nothing was deleted. PostHog deletes in the background, and only events from before the request. `GET /api/projects/<id>/persons/deletion_status/` lists event deletions that are still pending.

Document the request ticket ID and deletion timestamp in your support log.

### 3.1 PostHog data warehouse (Supabase source)

PostHog also holds a copy of some database rows: the views in the `analytics` schema (`supabase/migrations/20261009120000_analytics_views.sql`, `20261111120000_analytics_account_views.sql`, `20261215120000_social_stats.sql`, `20270221101300_workflow_analytics_views.sql`). Only ids, states, types, sizes and dates, never email, names, Twitch logins, tokens or anything a user typed. Basis: legitimate interest, the same as the server-side events. The `social_*` views hold StreamWizard's own channel stats (YouTube today), not user data.

- **Connection:** the PostHog source logs in as `posthog_reader`, a member of `analytics_reader`, created by hand per environment (`create role posthog_reader login password '...' in role analytics_reader;`). It can read the `analytics` views and nothing else. Host: the Supabase Session pooler, user `posthog_reader.<project-ref>`.
- **A new view isn't synced by itself.** Switch it on in PostHog → Data pipeline → Sources (the schema list of the source), per environment, after the migration ran there.
- **Sync method: full refresh on every table**, daily. Never incremental or CDC: a full refresh replaces PostHog's copy with what the views return now, so rows of a deleted or objecting account disappear at the next sync. An incremental sync would keep them.
- **Erasure:** nothing extra. Deleting the account (section 1 or 2) removes it from the views; the next sync removes it from PostHog. Before telling the user it is done, check the source's last sync time in PostHog → Data pipeline → Sources, or run a manual sync.
- **Objection (GDPR Art. 21):** add the account to the opt-out list with the service role:
  ```sql
  insert into public.analytics_opt_outs (user_id) values ('<supabase uuid>') on conflict do nothing;
  ```
  The views skip it from then on and the next sync drops its rows from PostHog. Server-side tracking reads the same table, so its events stop within 5 minutes in every app. Delete the PostHog person (section 3) for events already sent. (`POSTHOG_OPT_OUT_USER_IDS` is the older list and still works; move its ids into the table.)

---

## 4. Sentry — scrub user-linked issues

1. **Discover** → filter: `user.id:<supabase_uuid>` or `user.email:<email>`.
2. For each issue group, use **Delete & discard** if the issue contains PII and is user-specific.
3. **Settings → Security & Privacy → Data Scrubbing** — confirm default scrubbers for IP, cookies, and authorization headers are enabled.

For high-volume erasure, use the [Sentry Data Privacy API](https://docs.sentry.io/api/replay/delete-replay/) / issue deletion endpoints with the org auth token.

Twitch ID may appear in breadcrumbs; search `twitch_user_id` if needed.

---

## 5. Request checklist (30-day SLA)

| Step | Owner | Done |
|------|-------|------|
| Verify requester identity (reply from registered email / Twitch channel ownership) | Support | ☐ |
| Record request date + 30-day deadline | Support | ☐ |
| Cloud OBS: delete each instance on its node (2.2) | Engineering | ☐ |
| R2: media library and ticket attachments, and diagnostics files in Supabase storage (2.3) | Engineering | ☐ |
| Supabase: `delete_user_data_by_user_id` + `auth.admin.deleteUser`, Discord tables included (2.4) | Engineering | ☐ |
| PostHog: delete person by `distinct_id`, events and recordings included | Engineering | ☐ |
| PostHog warehouse: confirm a sync ran after the deletion (3.1) | Engineering | ☐ |
| Sentry: delete/scrub issues for `user.id` | Engineering | ☐ |
| Confirm no active Twitch EventSub subscriptions (re-auth would fail; optional cleanup via Twitch API) | Engineering | ☐ |
| Email user confirmation (erasure completed) | Support | ☐ |

---

## 6. Twitch token security (reference)

- OAuth scopes: `packages/schemas/src/twitch-scopes.ts` (`TWITCH_SCOPE_SETS`). Sign-in asks for `base` only; a feature set is requested from the page that needs it via `actions/auth/authorize-twitch.ts`. Product sets (`cloud_obs` → `channel:read:stream_key`) are only requested when the account holds that product. Free sets (`alert_bans` → `channel:moderate`, `alert_vips` → `channel:read:vips`, `alert_mods` → `moderation:read`) are only requested when the streamer turns that alert on. Every authorization keeps the sets the token already carries, and a plain sign-in that dropped some goes round once more (silently) to keep them.
- Granted scopes are stored in `integrations_twitch.twitch_scopes`, written from `/oauth2/validate` on sign-in, from the refresh response, and by the hourly validation sweep in rest-api (`src/jobs/twitch-token-validator.ts`), which also satisfies Twitch's hourly token-validation requirement.
- When Twitch refuses the stored refresh token for good (changed password, disconnected app), `@repo/twitch-api` sets `integrations_twitch.login_refused_at` and the dashboard asks the streamer to connect Twitch again. Storing another refresh token clears it (a trigger on the table). It is in the data export, and goes with the row when the account is deleted.
- Tokens encrypted at rest with **AES-256-GCM** before storage in `integrations_twitch` (`packages/supabase/src/crypto.ts`, callback `auth/callback/twitch/route.ts`).
- Requires `TOKEN_ENCRYPTION_KEY` (64-char hex) in deployment secrets.

---

## 7. Related documents

- Public Privacy Policy: `/privacy-policy`
- Public Terms of Service: `/terms-of-service`
- Legal imprint: bottom of both pages (`components/legal/legal-notice.tsx`)
