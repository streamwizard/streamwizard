-- Security definer functions run with an empty search_path (20270118120000),
-- and the thirteen that changed still do their work. Several of them catch
-- their own errors and carry on, so each check looks at what the function wrote.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(18);

-- These seven keep their setting here.
SELECT is_empty($$SELECT p.oid::regprocedure::text FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
      AND NOT coalesce(p.proconfig @> ARRAY['search_path=""'], false)
      AND p.proname NOT IN ('is_strong_admin', 'delete_user_data', 'reserve_user_asset',
        'claim_platform_events', 'complete_platform_event', 'release_platform_event_locks',
        'purge_old_discord_ticket_transcripts')
    ORDER BY 1$$,
  'security definer functions run with an empty search_path');

-- Fixtures --------------------------------------------------------------------------------
-- handle_new_user creates the users rows and the channel row.

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('d0118120-0000-4000-8000-0000000000a1', 'search-path-a@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9011812001","nickname":"search_path_a"}');
INSERT INTO public.user_roles (user_id, role) VALUES ('d0118120-0000-4000-8000-0000000000a1', 'admin');

-- Roles ---------------------------------------------------------------------------------------

SELECT ok(public.check_user_role('d0118120-0000-4000-8000-0000000000a1', 'admin')
    AND NOT public.check_user_role('d0118120-0000-4000-8000-0000000000a1', 'no_such_role'),
  'check_user_role(uuid, text) finds the role');
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"d0118120-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT ok(public.check_user_role('admin') AND NOT public.check_user_role('no_such_role'),
  'check_user_role(text) finds the caller''s role');
RESET ROLE;

-- Platform events --------------------------------------------------------------------------

SELECT is(public.platform_event_identity('d0118120-0000-4000-8000-0000000000a1') ->> 'twitch_user_id', '9011812001',
  'platform_event_identity reads the account''s channel');
SELECT isnt(public.emit_platform_event('swtest.search_path', 'd0118120-0000-4000-8000-0000000000a1', NULL, '{"n":1}'), NULL,
  'emit_platform_event stores the event');
SELECT is((SELECT count(*)::int FROM public.platform_events WHERE event_type = 'swtest.search_path'), 1,
  'and the row is there');

SELECT isnt(public.emit_twitch_token_refresh_failed('9011812001', 'refresh failed', 401), NULL,
  'emit_twitch_token_refresh_failed stores the first failure');
SELECT is(public.emit_twitch_token_refresh_failed('9011812001', 'refresh failed', 401), NULL,
  'and skips a second one inside six hours');
SELECT is((SELECT payload ->> 'twitch_username' FROM public.platform_events
    WHERE event_type = 'twitch.token_refresh_failed' AND subject_user_id = 'd0118120-0000-4000-8000-0000000000a1'),
  'search_path_a', 'with the channel named in the payload');

INSERT INTO public.platform_events (event_type, payload, created_at) VALUES
  ('message.deleted', '{"content":"old text","marker":"swtest-search-path"}', now() - interval '31 days');
SELECT cmp_ok(public.purge_platform_event_message_text(), '>=', 1, 'purge_platform_event_message_text removes old message text');
SELECT ok((SELECT payload ? 'text_purged' AND NOT payload ? 'content' FROM public.platform_events
    WHERE payload ->> 'marker' = 'swtest-search-path'), 'and marks the event');

-- Triggers that log an event ----------------------------------------------------------------------

INSERT INTO public.integrations_discord (user_id, discord_user_id, discord_username) VALUES
  ('d0118120-0000-4000-8000-0000000000a1', '9011812000000000d1', 'search_path_discord');
SELECT is((SELECT payload ->> 'discord_username' FROM public.platform_events
    WHERE event_type = 'discord.linked' AND subject_user_id = 'd0118120-0000-4000-8000-0000000000a1'),
  'search_path_discord', 'linking Discord logs discord.linked');

INSERT INTO public.twitch_clip_syncs (user_id, last_sync, clip_count, sync_status) VALUES
  ('d0118120-0000-4000-8000-0000000000a1', now(), 0, 'syncing');
SELECT is((SELECT count(*)::int FROM public.platform_events
    WHERE event_type = 'clips.sync_started' AND subject_user_id = 'd0118120-0000-4000-8000-0000000000a1'),
  1, 'starting a clip sync logs clips.sync_started');

INSERT INTO public.feedback (user_id, category, priority, title, description) VALUES
  ('d0118120-0000-4000-8000-0000000000a1', 'bug', 'low', 'search path', 'search path feedback');
SELECT is((SELECT payload ->> 'title' FROM public.platform_events
    WHERE event_type = 'feedback.submitted' AND subject_user_id = 'd0118120-0000-4000-8000-0000000000a1'),
  'search path', 'feedback logs feedback.submitted');

-- Storage usage -----------------------------------------------------------------------------

INSERT INTO public.user_assets (id, user_id, key, file_name, mime_type, size_bytes, kind, status) VALUES
  ('d0118120-0000-4000-8000-0000000000a2', 'd0118120-0000-4000-8000-0000000000a1', 'assets/search-path/a.png', 'a.png', 'image/png', 1234, 'image', 'ready');
SELECT is((SELECT used_bytes FROM public.user_storage_usage WHERE user_id = 'd0118120-0000-4000-8000-0000000000a1'),
  1234::bigint, 'a ready asset counts toward the owner''s storage');

-- Tickets -----------------------------------------------------------------------------------

INSERT INTO public.discord_ticket_categories (guild_id, slug, name) VALUES ('9011812000000000g1', 'general', 'General');
INSERT INTO public.discord_tickets (id, guild_id, ticket_number, channel_id, opener_discord_user_id, subject, description, category) VALUES
  ('d0118120-0000-4000-8000-0000000000b1', '9011812000000000g1', 1, '9011812000000000c1', '9011812000000000d1', 'Subject', 'Description', 'general');
INSERT INTO public.discord_ticket_answers (ticket_id, label, value) VALUES
  ('d0118120-0000-4000-8000-0000000000b1', 'Question', 'An answer');
SELECT public.archive_ticket_message('d0118120-0000-4000-8000-0000000000b1',
  '{"message_id":"9011812000000000m1","author_discord_id":"9011812000000000d1","author_name":"Opener","content":"Hello","created_at":"2027-01-18T12:00:00Z"}',
  true, false) \gset ignored_
SELECT is((SELECT m.content || ' / ' || (t.last_message_at = '2027-01-18T12:00:00Z')::text
    FROM public.discord_ticket_messages m JOIN public.discord_tickets t ON t.id = m.ticket_id
    WHERE m.message_id = '9011812000000000m1'),
  'Hello / true', 'archive_ticket_message stores the message and stamps the ticket');

UPDATE public.discord_tickets SET opener_discord_user_id = 'deleted' WHERE id = 'd0118120-0000-4000-8000-0000000000b1';
SELECT is((SELECT value FROM public.discord_ticket_answers WHERE ticket_id = 'd0118120-0000-4000-8000-0000000000b1'),
  '', 'removing the opener empties the ticket''s answers');

-- Clips nobody owns ------------------------------------------------------------------------------

INSERT INTO public.clip_folders (id, user_id, name, href) VALUES
  ('d0118120-0000-4000-8000-0000000000c1', 'd0118120-0000-4000-8000-0000000000a1', 'Search path', 'search-path');
INSERT INTO public.clips (twitch_clip_id, title, creator_name, url, broadcaster_name, created_at_twitch, user_id, broadcaster_id, creator_id) VALUES
  ('search-path-orphan', 'Orphan', 'a', 'https://clips.test/search-path', 'a', now(), NULL, '9011812001', '9011812001');
INSERT INTO public.clip_folder_junction (clip_id, user_id, folder_id) VALUES
  ('search-path-orphan', 'd0118120-0000-4000-8000-0000000000a1', 'd0118120-0000-4000-8000-0000000000c1');
DELETE FROM public.clip_folder_junction WHERE clip_id = 'search-path-orphan';
SELECT is_empty($$SELECT 1 FROM public.clips WHERE twitch_clip_id = 'search-path-orphan'$$,
  'a clip without an owner goes when its last folder entry goes');

SELECT * FROM finish();
ROLLBACK;
