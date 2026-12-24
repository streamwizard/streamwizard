-- Integration rows are written by the server (20270219120000), apart from the
-- two own-row writes the previous release makes (20270222100400), and
-- link_discord_integration stores the name and picture of the caller's own
-- Discord identity (20270219120100).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(34);

-- link_discord_integration still finishes a link by itself here, as in the first
-- day of 20270226210000. A database that is older than that stopped doing so.
CREATE OR REPLACE FUNCTION public.previous_web_app_finishes_links() RETURNS boolean
  LANGUAGE sql STABLE SET search_path = '' AS 'SELECT true';

-- Two Twitch signups; the signup triggers write users, integrations and
-- integrations_twitch.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('71900000-0000-4000-8000-0000000002a1', 'int-writes-a@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9719000201","nickname":"int_writes_a"}'),
  ('71900000-0000-4000-8000-0000000002b1', 'int-writes-b@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9719000202","nickname":"int_writes_b"}');

-- The Auth server writes the identity after a completed OAuth round trip.
INSERT INTO auth.identities (provider_id, user_id, identity_data, provider) VALUES
  ('9719000201', '71900000-0000-4000-8000-0000000002a1', '{"provider_id":"9719000201","nickname":"int_writes_a"}', 'twitch'),
  ('9719000202', '71900000-0000-4000-8000-0000000002b1', '{"provider_id":"9719000202","nickname":"int_writes_b"}', 'twitch'),
  ('971900000000000201', '71900000-0000-4000-8000-0000000002a1',
   '{"sub":"971900000000000201","full_name":"discord_a","avatar_url":"https://cdn.discordapp.com/avatars/971900000000000201/a.png"}',
   'discord'),
  ('971900000000000202', '71900000-0000-4000-8000-0000000002b1',
   '{"sub":"971900000000000202","full_name":"discord_b"}', 'discord');

-- Grants and policies ---------------------------------------------------------------
SELECT ok(NOT has_table_privilege('authenticated', 'public.integrations', 'INSERT, UPDATE, DELETE')
    AND NOT has_any_column_privilege('authenticated', 'public.integrations', 'INSERT, UPDATE'),
  'authenticated cannot write integrations');
SELECT ok(NOT has_table_privilege('authenticated', 'public.integrations_twitch', 'INSERT, UPDATE, DELETE')
    AND NOT has_any_column_privilege('authenticated', 'public.integrations_twitch', 'INSERT'),
  'authenticated can only update some columns of integrations_twitch');
SELECT ok(NOT has_table_privilege('authenticated', 'public.integrations_discord', 'INSERT, UPDATE')
    AND NOT has_any_column_privilege('authenticated', 'public.integrations_discord', 'INSERT, UPDATE'),
  'authenticated can only delete from integrations_discord');
SELECT ok(NOT has_table_privilege('anon', 'public.' || t, 'SELECT, INSERT, UPDATE, DELETE')
    AND NOT has_any_column_privilege('anon', 'public.' || t, 'SELECT, INSERT, UPDATE'),
  'anon holds nothing on ' || t)
  FROM unnest(ARRAY['integrations', 'integrations_twitch', 'integrations_discord']) AS t;
SELECT results_eq($$SELECT tablename || ': ' || cmd COLLATE "default" FROM pg_policies
    WHERE schemaname = 'public' AND tablename IN ('integrations', 'integrations_twitch', 'integrations_discord')
      AND cmd <> 'SELECT' ORDER BY 1$$,
  ARRAY['integrations_discord: DELETE', 'integrations_twitch: UPDATE'],
  'the only write policies on the three integration tables are the previous release''s');
SELECT ok(has_table_privilege('service_role', 'public.' || t, 'INSERT')
    AND has_table_privilege('service_role', 'public.' || t, 'UPDATE')
    AND has_table_privilege('service_role', 'public.' || t, 'DELETE'),
  'the service role still writes ' || t)
  FROM unnest(ARRAY['integrations', 'integrations_twitch', 'integrations_discord']) AS t;

SELECT ok(NOT has_function_privilege('anon', 'public.link_discord_integration(text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.link_discord_integration(text, text, text, text)', 'EXECUTE'),
  'anon cannot execute link_discord_integration');
SELECT ok(has_function_privilege('authenticated', 'public.link_discord_integration(text)', 'EXECUTE'),
  'signed-in users can execute link_discord_integration');

-- User A, signed in -----------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"71900000-0000-4000-8000-0000000002a1","role":"authenticated","aal":"aal1"}';

SELECT results_eq('SELECT twitch_user_id FROM public.integrations_twitch',
  ARRAY['9719000201'], 'a user still reads their own Twitch integration');
SELECT results_eq('SELECT user_id FROM public.integrations',
  ARRAY['71900000-0000-4000-8000-0000000002a1'::uuid], 'a user still reads their own integrations row');
SELECT throws_ok($$UPDATE public.integrations_twitch SET twitch_username = 'renamed'$$,
  '42501', NULL, 'a user cannot rename their Twitch integration');
SELECT throws_ok($$DELETE FROM public.integrations_twitch$$,
  '42501', NULL, 'a user cannot delete their Twitch integration');
SELECT throws_ok($$UPDATE public.integrations SET updated_at = now()$$,
  '42501', NULL, 'a user cannot update their integrations row');
SELECT throws_ok($$DELETE FROM public.integrations$$,
  '42501', NULL, 'a user cannot delete their integrations row');

-- Linking: the name and picture come from the identity.
SELECT throws_ok($$SELECT public.link_discord_integration('971900000000000202')$$,
  '42501', NULL, 'linking another user''s Discord identity is refused');
SELECT throws_ok($$SELECT public.link_discord_integration('971900000000000299')$$,
  '42501', NULL, 'linking a Discord id with no identity is refused');
SELECT lives_ok($$SELECT public.link_discord_integration('971900000000000201')$$,
  'linking the caller''s own Discord identity works');
SELECT results_eq('SELECT discord_user_id, discord_username, avatar FROM public.integrations_discord',
  $$VALUES ('971900000000000201', 'discord_a', 'https://cdn.discordapp.com/avatars/971900000000000201/a.png')$$,
  'the row holds the identity''s id, name and picture');

-- The four-argument version ignores the name, picture and email it is given.
SELECT lives_ok($$SELECT public.link_discord_integration('971900000000000201', 'someone_else', 'https://example.com/x.png', 'x@example.com')$$,
  'the four-argument version still links');
SELECT results_eq('SELECT discord_username, avatar, email FROM public.integrations_discord',
  $$VALUES ('discord_a', 'https://cdn.discordapp.com/avatars/971900000000000201/a.png', NULL::text)$$,
  'the row still holds the identity''s name and picture');
SELECT throws_ok($$SELECT public.link_discord_integration('971900000000000202', 'x', NULL, NULL)$$,
  '42501', NULL, 'the four-argument version refuses another user''s identity');

SELECT throws_ok($$UPDATE public.integrations_discord SET discord_username = 'renamed'$$,
  '42501', NULL, 'a user cannot update their Discord integration');
SELECT throws_ok($$INSERT INTO public.integrations_discord (user_id, discord_user_id, discord_username)
    VALUES ('71900000-0000-4000-8000-0000000002a1', '971900000000000299', 'planted')$$,
  '42501', NULL, 'a user cannot add a Discord integration directly');
SELECT results_eq('SELECT count(*)::int FROM public.integrations_discord', ARRAY[1],
  'a user still reads their own Discord integration');
RESET ROLE;

-- Identities with long or missing fields ---------------------------------------------
UPDATE auth.identities SET identity_data = jsonb_build_object(
    'link_finished', true, 'sub', '971900000000000202', 'full_name', repeat('n', 150), 'avatar_url', 'https://example.com/' || repeat('a', 600))
  WHERE provider = 'discord' AND provider_id = '971900000000000202';

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"71900000-0000-4000-8000-0000000002b1","role":"authenticated","aal":"aal1"}';
SELECT lives_ok($$SELECT public.link_discord_integration('971900000000000202')$$,
  'an identity with a long name and picture address still links');
SELECT results_eq('SELECT char_length(discord_username), avatar FROM public.integrations_discord',
  $$VALUES (100, NULL::text)$$, 'the name is cut at 100 characters and the long picture address is left out');
RESET ROLE;

UPDATE auth.identities SET identity_data = '{"sub":"971900000000000202"}'
  WHERE provider = 'discord' AND provider_id = '971900000000000202';

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"71900000-0000-4000-8000-0000000002b1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok($$SELECT public.link_discord_integration('971900000000000202')$$,
  '22023', NULL, 'an identity without a name is refused');

SET LOCAL "request.jwt.claims" TO '{"role":"authenticated"}';
SELECT throws_ok($$SELECT public.link_discord_integration('971900000000000202')$$,
  'P0001', 'Not authenticated', 'a token without a user is refused');
RESET ROLE;

-- The service role (the server's unlink and token writes) ------------------------------
SET LOCAL ROLE service_role;
SELECT results_eq(
  $$WITH u AS (UPDATE public.integrations_twitch SET twitch_scopes = ARRAY['clips:edit'], scopes_synced_at = now()
      WHERE user_id = '71900000-0000-4000-8000-0000000002a1' RETURNING twitch_user_id) SELECT twitch_user_id FROM u$$,
  ARRAY['9719000201'], 'the service role stores scopes');
SELECT results_eq(
  $$WITH d AS (DELETE FROM public.integrations_discord
      WHERE user_id = '71900000-0000-4000-8000-0000000002a1' RETURNING discord_user_id) SELECT discord_user_id FROM d$$,
  ARRAY['971900000000000201'], 'the service role removes a Discord link');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
