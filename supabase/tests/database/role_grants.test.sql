-- SW-542 (20261222161000): browser roles get only what the apps use. Policies
-- name their role, anon reaches only the public site's cms_* tables, and token
-- and password columns are server-only.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(29);

-- Grants and policies ---------------------------------------------------------------

SELECT is_empty($$SELECT tablename || '.' || policyname FROM pg_policies
    WHERE schemaname = 'public' AND roles = '{public}'$$,
  'no policy applies to the implicit public role');

SELECT is_empty($$SELECT c.relname FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
      AND c.relname NOT LIKE 'cms\_%'
      AND (has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
        OR has_any_column_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE'))$$,
  'anon holds no privilege beyond cms_*');
SELECT is_empty($$SELECT c.relname FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace
      AND CASE WHEN c.relkind = 'S' THEN has_sequence_privilege('anon', c.oid, 'USAGE, SELECT, UPDATE') ELSE false END$$,
  'anon holds no privilege on sequences');
-- 20261231190000: the same for signed-in users; the server keeps them.
SELECT is_empty($$SELECT c.relname FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace
      AND CASE WHEN c.relkind = 'S' THEN has_sequence_privilege('authenticated', c.oid, 'USAGE, SELECT, UPDATE') ELSE false END$$,
  'authenticated holds no privilege on sequences');
SELECT is_empty($$SELECT c.relname FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace
      AND CASE WHEN c.relkind = 'S' THEN NOT has_sequence_privilege('service_role', c.oid, 'USAGE') ELSE false END$$,
  'the service role keeps every sequence');

-- The signed-out blog and guides read exactly these.
SELECT ok(has_table_privilege('anon', 'public.' || t, 'SELECT'), 'anon still reads ' || t)
  FROM unnest(ARRAY['cms_content_published', 'cms_categories', 'cms_tags', 'cms_slug_redirects', 'cms_page_redirects']) AS t;
SELECT ok(has_column_privilege('anon', 'public.cms_authors', 'name', 'SELECT')
  AND has_column_privilege('anon', 'public.cms_assets', 'key', 'SELECT'), 'anon still reads author and image columns');

SELECT is_empty($$SELECT c.relname FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
      AND has_table_privilege('authenticated', c.oid, 'TRUNCATE, REFERENCES, TRIGGER')$$,
  'authenticated has no TRUNCATE, REFERENCES or TRIGGER on any table');

CREATE TABLE public.sw542_default_privileges_probe (id bigint GENERATED ALWAYS AS IDENTITY);
SELECT ok(NOT has_table_privilege('anon', 'public.sw542_default_privileges_probe', 'SELECT, INSERT, UPDATE, DELETE'),
  'a new table gives anon nothing by default');
SELECT ok(NOT has_sequence_privilege('anon', pg_get_serial_sequence('public.sw542_default_privileges_probe', 'id'), 'USAGE'),
  'a new sequence gives anon nothing by default');
SELECT ok(NOT has_sequence_privilege('authenticated', pg_get_serial_sequence('public.sw542_default_privileges_probe', 'id'), 'USAGE, SELECT, UPDATE'),
  'a new sequence gives authenticated nothing by default');
SELECT ok(has_sequence_privilege('service_role', pg_get_serial_sequence('public.sw542_default_privileges_probe', 'id'), 'USAGE'),
  'the service role still gets new sequences by default');
-- An identity column needs no sequence privilege from the role that inserts.
GRANT INSERT ON public.sw542_default_privileges_probe TO authenticated;
SET LOCAL ROLE authenticated;
SELECT lives_ok('INSERT INTO public.sw542_default_privileges_probe DEFAULT VALUES',
  'a signed-in insert into a table with an identity column works without one');
RESET ROLE;
SELECT ok(NOT has_table_privilege('authenticated', 'public.sw542_default_privileges_probe', 'TRUNCATE'),
  'a new table gives authenticated no TRUNCATE by default');
SELECT ok(has_table_privilege('service_role', 'public.sw542_default_privileges_probe', 'SELECT')
  AND has_table_privilege('service_role', 'public.sw542_default_privileges_probe', 'INSERT'),
  'the service role still gets new tables by default');

-- The service role keeps every table it had.
SELECT is_empty($$SELECT c.relname FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
      AND NOT (has_table_privilege('service_role', c.oid, 'SELECT') AND has_table_privilege('service_role', c.oid, 'INSERT')
        AND has_table_privilege('service_role', c.oid, 'UPDATE') AND has_table_privilege('service_role', c.oid, 'DELETE'))$$,
  'the service role reads and writes every table');

-- web-admin's live pages subscribe with the signed-in admin's session.
SELECT is_empty($$SELECT r.prrelid::regclass FROM pg_publication_rel r
    JOIN pg_publication p ON p.oid = r.prpubid
    WHERE p.pubname = 'supabase_realtime' AND NOT has_table_privilege('authenticated', r.prrelid, 'SELECT')$$,
  'authenticated still reads every Realtime table');

SELECT is_empty($$SELECT p.proname FROM pg_proc p
    WHERE p.oid IN ('public.next_ticket_number(text)'::regprocedure,
                    'public.record_guild_member_join(text, text, integer)'::regprocedure,
                    'public.increment_daily_activity(text, text, date, integer, integer, integer, integer)'::regprocedure,
                    'public.overlay_scenes_set_updated_at()'::regprocedure,
                    'public.strip_platform_event_text(jsonb, text[])'::regprocedure)
      AND NOT coalesce(p.proconfig @> ARRAY['search_path=""'], false)$$,
  'the five functions run with an empty search_path');

-- Fixtures -----------------------------------------------------------------------------

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('54200000-0000-4000-8000-0000000000a1', 'sw542-a@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9542000001","nickname":"sw542_a"}');

-- Token and password columns ------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"54200000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT results_eq('SELECT twitch_user_id FROM public.integrations_twitch', ARRAY['9542000001'],
  'the owner still reads their Twitch identity');
SELECT lives_ok('SELECT twitch_scopes FROM public.integrations_twitch', 'the owner still reads their scopes');
SELECT throws_ok('SELECT access_token_ciphertext FROM public.integrations_twitch', '42501', NULL,
  'the owner cannot read the Twitch token ciphertext');
SELECT throws_ok('SELECT refresh_token_ciphertext FROM public.integrations_discord', '42501', NULL,
  'the owner cannot read the Discord token ciphertext');
SELECT lives_ok('SELECT discord_username FROM public.integrations_discord', 'the owner still reads their Discord identity');
RESET ROLE;

SELECT ok(NOT has_any_column_privilege('anon', 'public.obs_instances', 'SELECT')
    AND NOT has_column_privilege('authenticated', 'public.obs_instances', 'vnc_password_ciphertext', 'SELECT'),
  'instance passwords are readable by neither anon nor authenticated');

-- user_state_definitions --------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"54200000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok($$INSERT INTO public.user_state_definitions (user_id, key, reset_policy) VALUES ('54200000-0000-4000-8000-0000000000a1', 'sys.stream_id', 'stream')$$,
  '23514', NULL, 'nobody can define a sys.* key (the key format excludes it)');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
