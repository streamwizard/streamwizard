-- Signed-in users hold a grant exactly where a row policy covers the action,
-- and a new table starts with no browser access (20270118100000, 20270118100100).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(20);

-- One row per table and action: is it granted to authenticated (on the table
-- or on any column), and does a permissive policy for authenticated cover it.
CREATE TEMP VIEW authenticated_access AS
SELECT c.relname AS tbl, a.act,
  has_table_privilege('authenticated', c.oid, a.act)
    OR (a.act <> 'DELETE' AND has_any_column_privilege('authenticated', c.oid, a.act)) AS granted,
  EXISTS (SELECT 1 FROM pg_policy p
    WHERE p.polrelid = c.oid AND p.polpermissive AND p.polcmd IN (a.cmd, '*')
      AND (p.polroles @> ARRAY[0::oid] OR p.polroles @> ARRAY[(SELECT r.oid FROM pg_roles r WHERE r.rolname = 'authenticated')])) AS has_policy
FROM pg_class c
CROSS JOIN (VALUES ('SELECT', 'r'), ('INSERT', 'a'), ('UPDATE', 'w'), ('DELETE', 'd')) AS a(act, cmd)
WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p');

-- Grants and policies, every table ----------------------------------------------------

-- The premise of the next two: without a policy, a grant reaches no rows.
SELECT is_empty($$SELECT c.relname FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity$$,
  'every table has row-level security on');
-- broadcaster_live_status is not part of this change.
SELECT is_empty($$SELECT tbl || ': ' || act FROM authenticated_access
    WHERE granted AND NOT has_policy AND tbl <> 'broadcaster_live_status' ORDER BY 1$$,
  'authenticated holds no grant for an action no policy covers');
-- When a migration takes a grant away, it drops or narrows the policy too.
SELECT is_empty($$SELECT tbl || ': ' || act FROM authenticated_access WHERE has_policy AND NOT granted ORDER BY 1$$,
  'every action a policy covers for authenticated is granted');
SELECT is_empty($$SELECT c.relname FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
      AND has_table_privilege('authenticated', c.oid, 'MAINTAIN')$$,
  'authenticated has no MAINTAIN on any table');

-- What the dashboard does with the user's session.
SELECT ok(has_table_privilege('authenticated', 'public.clip_folder_junction', 'INSERT')
    AND has_table_privilege('authenticated', 'public.clip_folder_junction', 'DELETE'),
  'users still file clips in their folders and take them out');

-- New tables ----------------------------------------------------------------------------

CREATE TABLE public.default_privileges_probe (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY);
SELECT ok(NOT has_table_privilege('authenticated', 'public.default_privileges_probe', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN'),
  'a new table gives authenticated nothing by default');
SELECT ok(NOT has_table_privilege('anon', 'public.default_privileges_probe', 'SELECT, INSERT, UPDATE, DELETE'),
  'a new table gives anon nothing by default');
SELECT ok(has_table_privilege('service_role', 'public.default_privileges_probe', 'SELECT')
    AND has_table_privilege('service_role', 'public.default_privileges_probe', 'INSERT')
    AND has_table_privilege('service_role', 'public.default_privileges_probe', 'UPDATE')
    AND has_table_privilege('service_role', 'public.default_privileges_probe', 'DELETE'),
  'the service role still gets new tables by default');

-- Fixtures --------------------------------------------------------------------------------
-- handle_new_user creates the users rows, and the channel row for a Twitch sign-up.

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('d0118000-0000-4000-8000-0000000000a1', 'grants-admin@test.local', '{"provider":"email"}', '{}'),
  ('d0118000-0000-4000-8000-0000000000b1', 'grants-owner@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9011800001","nickname":"grants_owner"}'),
  ('d0118000-0000-4000-8000-0000000000c1', 'grants-other@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9011800002","nickname":"grants_other"}');
INSERT INTO public.user_roles (user_id, role) VALUES ('d0118000-0000-4000-8000-0000000000a1', 'admin');

INSERT INTO public.system_events (event_type, provider, broadcaster_id) VALUES
  ('grants.test', 'system', '9011800001');
INSERT INTO public.vods (broadcaster_id, stream_id, started_at) VALUES
  ('9011800001', 'grants-stream-1', now());
INSERT INTO public.obs_nodes (id, name, max_instances) VALUES
  ('d0118000-0000-4000-8000-0000000000d1', 'grants-obs-node', 1);
INSERT INTO public.obs_node_api_keys (node_id, key_hash) VALUES
  ('d0118000-0000-4000-8000-0000000000d1', 'grants-obs-node-key-hash');
INSERT INTO public.ingest_nodes (id, name) VALUES
  ('d0118000-0000-4000-8000-0000000000e1', 'grants-ingest-node');
INSERT INTO public.ingest_node_api_keys (node_id, key_hash) VALUES
  ('d0118000-0000-4000-8000-0000000000e1', 'grants-ingest-node-key-hash');

-- The channel's owner ------------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"d0118000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT results_eq($$SELECT event_type FROM public.system_events WHERE event_type = 'grants.test'$$, ARRAY['grants.test'],
  'the owner still reads their channel''s system events');
SELECT results_eq($$SELECT stream_id FROM public.vods WHERE stream_id = 'grants-stream-1'$$, ARRAY['grants-stream-1'],
  'the owner still reads their streams');
SELECT throws_ok($$INSERT INTO public.system_events (event_type, provider, broadcaster_id) VALUES ('grants.test', 'system', '9011800001')$$,
  '42501', NULL, 'the owner cannot add system events');
SELECT throws_ok($$UPDATE public.vods SET video_id = 'grants-video-1' WHERE stream_id = 'grants-stream-1'$$,
  '42501', NULL, 'the owner cannot change a stream row');
SELECT throws_ok($$DELETE FROM public.vods WHERE stream_id = 'grants-stream-1'$$,
  '42501', NULL, 'the owner cannot delete a stream row');
SELECT is_empty('SELECT id FROM public.obs_node_api_keys', 'a user who is not an admin reads no OBS node keys');
SELECT is_empty('SELECT id FROM public.ingest_node_api_keys', 'a user who is not an admin reads no ingest node keys');

-- Another signed-in user ---------------------------------------------------------------------

SET LOCAL "request.jwt.claims" TO '{"sub":"d0118000-0000-4000-8000-0000000000c1","role":"authenticated","aal":"aal1"}';
SELECT is_empty($$SELECT 1 FROM public.system_events WHERE event_type = 'grants.test'$$,
  'another user reads none of the channel''s system events');
RESET ROLE;

-- An admin with a second factor -----------------------------------------------------------------

DO $$
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object(
    'sub', 'd0118000-0000-4000-8000-0000000000a1', 'role', 'authenticated', 'aal', 'aal2',
    'amr', jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', extract(epoch FROM now())::bigint))
  )::text, true);
END $$;
SET LOCAL ROLE authenticated;
SELECT results_eq($$SELECT node_id FROM public.obs_node_api_keys WHERE node_id = 'd0118000-0000-4000-8000-0000000000d1'$$,
  ARRAY['d0118000-0000-4000-8000-0000000000d1'::uuid], 'an admin still sees which OBS node has a key');
SELECT results_eq($$SELECT node_id FROM public.ingest_node_api_keys WHERE node_id = 'd0118000-0000-4000-8000-0000000000e1'$$,
  ARRAY['d0118000-0000-4000-8000-0000000000e1'::uuid], 'an admin still sees which ingest node has a key');
SELECT throws_ok($$INSERT INTO public.obs_node_api_keys (node_id, key_hash) VALUES ('d0118000-0000-4000-8000-0000000000d1', 'grants-second')$$,
  '42501', NULL, 'an admin session cannot add a node key');
SELECT throws_ok($$DELETE FROM public.ingest_node_api_keys WHERE node_id = 'd0118000-0000-4000-8000-0000000000e1'$$,
  '42501', NULL, 'an admin session cannot delete a node key');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
