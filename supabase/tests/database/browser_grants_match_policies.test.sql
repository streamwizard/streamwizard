-- Signed-in users hold a grant exactly where a row policy covers the action,
-- every policy says whose rows it is about, and a new table starts with no
-- browser access (20270218100000, 20270218100100).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(24);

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

-- Whose rows a policy is about, every table ---------------------------------------------
-- Each side of an OR compares a column with the caller's id or channel, or asks
-- for the admin role. What everyone may read is listed here, word for word, so
-- a wider rule on one of these tables fails too.

CREATE TEMP TABLE readable_by_all (tbl text, rule text, reason text NOT NULL, PRIMARY KEY (tbl, rule));
INSERT INTO readable_by_all VALUES
  ('cms_assets', $$status = 'ready'::text) AND (EXISTS ( SELECT 1 FROM cms_authors a WHERE ((a.avatar_asset_id = cms_assets.id) AND (a.deleted_at IS NULL$$, 'author pictures on the site'),
  ('cms_authors', 'deleted_at IS NULL', 'author pages on the site'),
  ('cms_categories', 'true', 'category pages on the site'),
  ('cms_content_published', 'true', 'the published posts'),
  ('cms_page_redirects', $$type = 'category'::text$$, 'old addresses of pages on the site'),
  ('cms_page_redirects', 'EXISTS ( SELECT 1 FROM cms_authors a WHERE ((a.id = cms_page_redirects.author_id) AND (a.deleted_at IS NULL', 'the same, for author pages'),
  ('cms_slug_redirects', 'EXISTS ( SELECT 1 FROM cms_content_published p WHERE (p.content_id = cms_slug_redirects.content_id', 'old addresses of published posts'),
  ('cms_tags', 'true', 'tags on the site'),
  ('default_chat_commands', 'true', 'the commands every channel starts with'),
  ('overlay_template_items', 'EXISTS ( SELECT 1 FROM overlay_templates t WHERE ((t.id = overlay_template_items.template_id) AND t.is_published', 'published templates'),
  ('overlay_templates', 'is_published', 'published templates'),
  ('overlay_widget_library_entries', 'is_approved = true', 'the public widget library'),
  ('overlay_widget_templates', 'is_published', 'published templates'),
  ('plans', 'true', 'the plans to choose from'),
  ('products', 'true', 'the plans to choose from'),
  ('system_events', $$SELECT auth.jwt() AS jwt) ->> 'role'::text) = 'service_role'::text$$, 'nobody: only the service role has this claim'),
  ('workflow_plan_limits', 'true', 'what each plan includes'),
  ('workflow_templates', 'is_public', 'published templates');

-- One row per side of an OR, for every policy a visitor or a signed-in user
-- goes through. A write rule that is left out is the read rule, and an insert
-- without one is open.
CREATE TEMP VIEW browser_policy_rules AS
SELECT p.schemaname, p.tablename::text COLLATE "default" AS tbl, p.cmd, p.policyname::text COLLATE "default" AS policy,
  btrim(regexp_replace(side, '\s+', ' ', 'g'), ' ()') AS rule
FROM pg_policies p
CROSS JOIN LATERAL (VALUES (CASE WHEN p.cmd <> 'INSERT' THEN coalesce(p.qual, 'true') END),
  (CASE WHEN p.cmd IN ('INSERT', 'UPDATE', 'ALL') THEN coalesce(p.with_check, p.qual, 'true') END)) AS c(clause)
CROSS JOIN LATERAL regexp_split_to_table(c.clause, ' OR ') AS side
WHERE p.schemaname IN ('public', 'realtime', 'storage') AND p.permissive = 'PERMISSIVE'
  AND p.roles && ARRAY['public', 'anon', 'authenticated']::name[];

CREATE TEMP VIEW open_policies AS
SELECT DISTINCT r.tbl || ': ' || r.policy AS name FROM browser_policy_rules r
WHERE r.rule <> 'false'
  AND r.rule !~ 'auth\.uid\(\)( AS uid\))? = (\w+\.)?\w+|= (\( SELECT )?auth\.uid\(\)'
  AND r.rule !~ '= \( SELECT jwt_broadcaster_id\(\)'
  AND r.rule !~ '(?<!NOT \( )SELECT (is_strong_admin\(\)|check_user_role\(''smp_admin''::text\))'
  AND NOT (r.cmd = 'SELECT' AND EXISTS (SELECT 1 FROM readable_by_all e WHERE e.tbl = r.tbl AND e.rule = r.rule));

SELECT is_empty('SELECT name FROM open_policies ORDER BY 1',
  'every policy names the user, the channel or the admin, or is on the list above');
SELECT is_empty($$SELECT e.tbl || ': ' || e.rule FROM readable_by_all e
    WHERE NOT EXISTS (SELECT 1 FROM browser_policy_rules r WHERE r.tbl = e.tbl AND r.rule = e.rule) ORDER BY 1$$,
  'everything on the list is still a rule of its table');

-- What the check makes of rules that let everyone in.
CREATE TABLE public.open_policy_probe (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id uuid);
CREATE POLICY a_own ON public.open_policy_probe TO authenticated USING ((SELECT auth.uid()) = user_id);
CREATE POLICY b_true ON public.open_policy_probe FOR SELECT USING (true);
CREATE POLICY c_signed_in ON public.open_policy_probe FOR SELECT TO authenticated USING ((SELECT auth.uid()) IS NOT NULL);
CREATE POLICY d_or_true ON public.open_policy_probe FOR DELETE TO authenticated USING ((SELECT auth.uid()) = user_id OR id > 0);
CREATE POLICY e_insert ON public.open_policy_probe FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY f_moves ON public.open_policy_probe FOR UPDATE TO authenticated USING ((SELECT auth.uid()) = user_id) WITH CHECK (true);
CREATE POLICY g_not_admin ON public.open_policy_probe FOR SELECT TO authenticated USING (NOT (SELECT public.is_strong_admin()));
SELECT results_eq($$SELECT name FROM open_policies WHERE name LIKE 'open_policy_probe:%' ORDER BY 1$$,
  $$SELECT 'open_policy_probe: ' || p FROM unnest(ARRAY['b_true', 'c_signed_in', 'd_or_true', 'e_insert', 'f_moves', 'g_not_admin']) AS p$$,
  'an open rule is named, also behind an OR or for writes only');
DROP TABLE public.open_policy_probe;
ALTER POLICY "overlay_templates_select_published" ON public.overlay_templates USING (true);
SELECT results_eq($$SELECT name FROM open_policies WHERE name LIKE 'overlay_templates:%'$$, ARRAY['overlay_templates: overlay_templates_select_published'],
  'a wider rule on a table that is partly public is named too');
ALTER POLICY "overlay_templates_select_published" ON public.overlay_templates USING (is_published);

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
