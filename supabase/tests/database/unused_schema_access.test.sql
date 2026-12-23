-- Unused functions are gone, testimonials is service-role only (20270219140000),
-- pending_clips too apart from what the previous release adds to it
-- (20270222100400), and admin_query_stats lists the API roles'
-- statements only (20270219140100).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(18);

-- Functions -----------------------------------------------------------------------
SELECT is_empty($$SELECT p.oid::regprocedure::text FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('add_clip_to_folder', 'remove_clip_from_folder', 'create_workflow_trigger')$$,
  'the three unused functions are gone');

-- Grants and policies ---------------------------------------------------------------
SELECT ok(NOT has_table_privilege(r, 'public.' || t, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
    AND NOT has_any_column_privilege(r, 'public.' || t, 'SELECT, INSERT, UPDATE'),
  r || ' holds no privilege on ' || t)
  FROM (VALUES ('pending_clips', 'anon'), ('testimonials', 'anon'), ('testimonials', 'authenticated')) AS x(t, r);
SELECT ok(NOT has_table_privilege('authenticated', 'public.pending_clips', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
    AND NOT has_any_column_privilege('authenticated', 'public.pending_clips', 'UPDATE'),
  'authenticated holds no table-wide privilege on pending_clips and updates no column');
SELECT is_empty($$SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'testimonials'$$,
  'testimonials has no policies');
SELECT is_empty($$SELECT c.relname FROM pg_class c
    WHERE c.oid IN ('public.pending_clips'::regclass, 'public.testimonials'::regclass) AND NOT c.relrowsecurity$$,
  'row-level security stays on for both');

-- Fixtures ---------------------------------------------------------------------------
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('71900000-0000-4000-8000-0000000004a1', 'unused-schema-a@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9719000401","nickname":"unused_schema_a"}');
INSERT INTO public.pending_clips (clip_id, broadcaster_id) VALUES ('UnusedSchemaClip-1', '9719000401');
INSERT INTO public.testimonials (content, username, href, profile_img, user_id) VALUES
  ('Great', 'unused_schema_a', 'https://example.com', 'https://example.com/a.png', '71900000-0000-4000-8000-0000000004a1');

-- A signed-in user ---------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"71900000-0000-4000-8000-0000000004a1","role":"authenticated","aal":"aal1","user_metadata":{"provider_id":"9719000401"}}';
SELECT throws_ok('SELECT clip_id FROM public.pending_clips', '42501', NULL, 'a signed-in user cannot read the clips in pending_clips');
SELECT throws_ok($$UPDATE public.pending_clips SET status = 'ready'$$,
  '42501', NULL, 'a signed-in user cannot change a pending clip');
SELECT throws_ok('SELECT id FROM public.testimonials', '42501', NULL, 'a signed-in user cannot read testimonials');
SELECT throws_ok($$INSERT INTO public.testimonials (content, username, href, profile_img) VALUES ('x', 'x', 'x', 'x')$$,
  '42501', NULL, 'a signed-in user cannot add a testimonial');
SELECT throws_ok('SELECT * FROM public.admin_query_stats(5)', '42501', NULL,
  'a signed-in user cannot read query stats');

-- Recorded for the query stats checks below; the column name is what marks it.
SELECT 1 AS query_stats_probe_api_role FROM pg_sleep(0.5);
RESET ROLE;

SET LOCAL ROLE anon;
SELECT throws_ok('SELECT id FROM public.testimonials', '42501', NULL, 'anon cannot read testimonials');
RESET ROLE;

-- The same weight, run by the database owner.
SELECT 1 AS query_stats_probe_owner FROM pg_sleep(0.5);

-- The service role: the data export, account deletion and the monitor ---------------------
SET LOCAL ROLE service_role;
SELECT results_eq($$SELECT clip_id FROM public.pending_clips WHERE broadcaster_id = '9719000401'$$,
  ARRAY['UnusedSchemaClip-1'], 'the service role still reads pending_clips');
SELECT results_eq($$SELECT content FROM public.testimonials WHERE user_id = '71900000-0000-4000-8000-0000000004a1'$$,
  ARRAY['Great'], 'the service role still reads testimonials');
SELECT lives_ok($$DELETE FROM public.pending_clips WHERE broadcaster_id = '9719000401'$$,
  'the service role still deletes pending_clips rows');

SELECT isnt_empty($$SELECT 1 FROM public.admin_query_stats(200) WHERE query LIKE '%query_stats_probe_api_role%'$$,
  'query stats list a statement a signed-in user ran');
SELECT is_empty($$SELECT 1 FROM public.admin_query_stats(200) WHERE query LIKE '%query_stats_probe_owner%'$$,
  'query stats leave out a statement the database owner ran');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
