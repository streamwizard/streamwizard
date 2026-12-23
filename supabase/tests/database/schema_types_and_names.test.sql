-- Column types and constraint names that follow the rest of the schema:
-- twitch_clip_syncs timestamps, who cms_proposals points at, three names.
-- Run: supabase test db --local
-- Everything happens inside one transaction that is rolled back.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(13);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('a1150000-0000-4000-8000-000000000001', 'sw-names-agent-owner@example.test', '{"provider":"email"}', '{}'),
  ('a1150000-0000-4000-8000-000000000002', 'sw-names-decider@example.test', '{"provider":"email"}', '{}'),
  ('a1150000-0000-4000-8000-000000000003', 'sw-names-syncer@example.test', '{"provider":"email"}', '{}');

-- twitch_clip_syncs ---------------------------------------------------------------
SELECT col_type_is('public', 'twitch_clip_syncs', 'created_at', 'timestamp with time zone', 'created_at is a moment, not a wall-clock time');
SELECT col_type_is('public', 'twitch_clip_syncs', 'updated_at', 'timestamp with time zone', 'updated_at is a moment, not a wall-clock time');

-- Written by a session in one zone, read by a session in another.
SET LOCAL timezone = 'Asia/Tokyo';
INSERT INTO public.twitch_clip_syncs (user_id, last_sync, clip_count, sync_status)
  VALUES ('a1150000-0000-4000-8000-000000000003', now(), 0, 'completed');
SET LOCAL timezone = 'UTC';
SELECT results_eq(
  $$SELECT created_at, updated_at FROM public.twitch_clip_syncs WHERE user_id = 'a1150000-0000-4000-8000-000000000003'$$,
  $$SELECT now(), now()$$,
  'the defaults store the moment of the insert, whatever zone the session is in');

-- cms_proposals -------------------------------------------------------------------
SELECT fk_ok('public', 'cms_proposals', 'created_by', 'auth', 'users', 'id', 'created_by points at the account');
SELECT fk_ok('public', 'cms_proposals', 'decided_by', 'auth', 'users', 'id', 'decided_by points at the account');
SELECT is(
  (SELECT string_agg(format('%s %s %s', conname, convalidated, confdeltype), ', ' ORDER BY conname)
   FROM pg_catalog.pg_constraint
   WHERE conrelid = 'public.cms_proposals'::regclass
     AND conname IN ('cms_proposals_created_by_fkey', 'cms_proposals_decided_by_fkey')),
  'cms_proposals_created_by_fkey t n, cms_proposals_decided_by_fkey t n',
  'both keys are checked for every row, and clear the column when the account goes');

-- Two accounts without a profile row.
DELETE FROM public.users WHERE id IN ('a1150000-0000-4000-8000-000000000001', 'a1150000-0000-4000-8000-000000000002');
INSERT INTO public.cms_content (id, type, title, slug) VALUES
  ('a1150000-0000-4000-8000-0000000000c1', 'guide', 'Names', 'sw-names-guide');
SELECT lives_ok(
  $$INSERT INTO public.cms_proposals (id, content_id, agent_name, created_by, base_version, base, proposed)
    VALUES ('a1150000-0000-4000-8000-0000000000d1', 'a1150000-0000-4000-8000-0000000000c1', 'Claude',
      'a1150000-0000-4000-8000-000000000001', 0, '{}', '{}')$$,
  'a proposal for an account without a profile row is stored');
SELECT lives_ok(
  $$UPDATE public.cms_proposals SET status = 'dismissed', decided_by = 'a1150000-0000-4000-8000-000000000002', decided_at = now()
    WHERE id = 'a1150000-0000-4000-8000-0000000000d1'$$,
  'an account without a profile row decides on it');
SELECT throws_ok(
  $$INSERT INTO public.cms_proposals (content_id, agent_name, created_by, base_version, base, proposed)
    VALUES ('a1150000-0000-4000-8000-0000000000c1', 'Claude', 'a1150000-0000-4000-8000-0000000000ff', 0, '{}', '{}')$$,
  '23503', NULL, 'an id that is no account is refused');

DELETE FROM auth.users WHERE id IN ('a1150000-0000-4000-8000-000000000001', 'a1150000-0000-4000-8000-000000000002');
SELECT results_eq(
  $$SELECT created_by, decided_by, status FROM public.cms_proposals WHERE id = 'a1150000-0000-4000-8000-0000000000d1'$$,
  $$VALUES (NULL::uuid, NULL::uuid, 'dismissed')$$,
  'the proposal stays when both accounts are deleted, without them');

-- Names ---------------------------------------------------------------------------
SELECT is(
  (SELECT string_agg(format('%s.%s %s', t.relname, c.conname, c.contype), ', ' ORDER BY c.conname)
   FROM pg_catalog.pg_constraint c
   JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
   WHERE c.connamespace = 'public'::regnamespace
     AND c.conname IN ('commands_pkey', 'command_settings_pkey',
       'broadcaster_live_status_broadcaster_id_key', 'unique_broadcaster_live_status',
       'stream_viewer_counts_broadcaster_id_fkey', 'fk_broadcaster')),
  'broadcaster_live_status.broadcaster_live_status_broadcaster_id_key u, commands.commands_pkey p, '
    || 'stream_viewer_counts.stream_viewer_counts_broadcaster_id_fkey f',
  'the three constraints carry the name of their table and column, and the old names are gone');
SELECT has_index('public', 'commands', 'commands_pkey', 'the primary key index of commands was renamed with it');
SELECT has_index('public', 'broadcaster_live_status', 'broadcaster_live_status_broadcaster_id_key',
  'the unique index of broadcaster_live_status was renamed with it');

SELECT * FROM finish();
ROLLBACK;
