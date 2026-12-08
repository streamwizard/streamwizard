-- SW-542 (20261208150000): browser roles get only what the apps use.
-- Policies name their role, anon reaches only the public site's tables,
-- library reviews and installs the source snapshot taken at submission and count once
-- per user, token and password columns are server-only, sys.* state
-- definitions are server-owned.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(29);

-- Grants and policies ---------------------------------------------------------------

SELECT is_empty($$SELECT tablename || '.' || policyname FROM pg_policies
    WHERE schemaname = 'public' AND roles = '{public}' AND tablename <> 'clips'$$,
  'no policy outside clips applies to the implicit public role');

SELECT is_empty($$SELECT c.relname FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
      AND c.relname <> 'clips' AND c.relname NOT LIKE 'cms\_%' AND c.relname <> 'testimonials'
      AND (has_table_privilege('anon', c.oid, 'SELECT') OR has_table_privilege('anon', c.oid, 'INSERT')
        OR has_table_privilege('anon', c.oid, 'UPDATE') OR has_table_privilege('anon', c.oid, 'DELETE')
        OR has_any_column_privilege('anon', c.oid, 'SELECT'))$$,
  'anon holds no privilege beyond clips, cms_* and testimonials');

SELECT ok(has_table_privilege('anon', 'public.testimonials', 'SELECT')
    AND NOT has_table_privilege('anon', 'public.testimonials', 'INSERT'),
  'anon reads testimonials and nothing more');

SELECT is_empty($$SELECT c.relname FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND c.relname <> 'clips'
      AND has_table_privilege('authenticated', c.oid, 'TRUNCATE')$$,
  'authenticated cannot TRUNCATE any table');

CREATE TABLE public.sw542_default_privileges_probe (id int);
SELECT ok(NOT has_table_privilege('anon', 'public.sw542_default_privileges_probe', 'SELECT'),
  'a new table gives anon nothing by default');
SELECT ok(NOT has_table_privilege('authenticated', 'public.sw542_default_privileges_probe', 'TRUNCATE'),
  'a new table gives authenticated no TRUNCATE by default');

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
   '{"provider_id":"9542000001","nickname":"sw542_a"}'),
  ('54200000-0000-4000-8000-0000000000b1', 'sw542-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.overlay_widgets (id, user_id, name, html) VALUES
  ('54200000-0000-4000-8000-0000000000a2', '54200000-0000-4000-8000-0000000000a1', 'Counter', '<b>v1</b>'),
  ('54200000-0000-4000-8000-0000000000b2', '54200000-0000-4000-8000-0000000000b1', 'Other', '<i>b</i>');

-- Widget library: author ------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"54200000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT lives_ok($$INSERT INTO public.overlay_widget_library_entries (widget_id, user_id, title)
    VALUES ('54200000-0000-4000-8000-0000000000a2', '54200000-0000-4000-8000-0000000000a1', 'Counter')$$,
  'the author lists their own widget');
SELECT throws_ok($$INSERT INTO public.overlay_widget_library_entries (widget_id, user_id, title)
    VALUES ('54200000-0000-4000-8000-0000000000b2', '54200000-0000-4000-8000-0000000000a1', 'Not mine')$$,
  '42501', NULL, 'nobody can list a widget they do not own');
SELECT throws_ok($$UPDATE public.overlay_widget_library_entries SET source = '{"html":"x"}'$$,
  '42501', NULL, 'the author cannot write the source snapshot');
RESET ROLE;
UPDATE public.overlay_widget_library_entries SET id = '54200000-0000-4000-8000-0000000000a3'
WHERE widget_id = '54200000-0000-4000-8000-0000000000a2';

-- Approval (service role) publishes the snapshot.
SELECT is((SELECT source->>'html' FROM public.overlay_widget_library_entries WHERE id = '54200000-0000-4000-8000-0000000000a3'),
  '<b>v1</b>', 'submitting copies the widget source into the entry');

-- The author changes the code while the entry waits for review.
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"54200000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
UPDATE public.overlay_widgets SET html = '<script>v2</script>' WHERE id = '54200000-0000-4000-8000-0000000000a2';
RESET ROLE;
UPDATE public.overlay_widget_library_entries SET is_approved = true WHERE id = '54200000-0000-4000-8000-0000000000a3';
SELECT is((SELECT source->>'html' FROM public.overlay_widget_library_entries WHERE id = '54200000-0000-4000-8000-0000000000a3'),
  '<b>v1</b>', 'approval publishes the submitted snapshot, not later edits');

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"54200000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
UPDATE public.overlay_widget_library_entries SET title = 'Counter 2' WHERE id = '54200000-0000-4000-8000-0000000000a3';
RESET ROLE;
SELECT ok((SELECT NOT is_approved AND source->>'html' = '<script>v2</script>'
    FROM public.overlay_widget_library_entries WHERE id = '54200000-0000-4000-8000-0000000000a3'),
  'a listing edit sends the entry back to review with a fresh snapshot');
UPDATE public.overlay_widget_library_entries SET is_approved = true WHERE id = '54200000-0000-4000-8000-0000000000a3';
SELECT is((SELECT source->>'html' FROM public.overlay_widget_library_entries WHERE id = '54200000-0000-4000-8000-0000000000a3'),
  '<script>v2</script>', 're-approval publishes the re-submitted snapshot');

-- Widget library: another user installs -------------------------------------------------

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"54200000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT is((SELECT source->>'html' FROM public.overlay_widget_library_entries WHERE id = '54200000-0000-4000-8000-0000000000a3'),
  '<script>v2</script>', 'another user reads the approved snapshot');
SELECT lives_ok($$SELECT public.increment_widget_installs('54200000-0000-4000-8000-0000000000a3')$$, 'an install is counted');
SELECT lives_ok($$SELECT public.increment_widget_installs('54200000-0000-4000-8000-0000000000a3')$$, 'a repeat install does not error');
SELECT throws_ok('SELECT 1 FROM public.overlay_widget_library_installs', '42501', NULL,
  'users cannot read who installed what');
RESET ROLE;
SELECT is((SELECT installs FROM public.overlay_widget_library_entries WHERE id = '54200000-0000-4000-8000-0000000000a3'),
  1, 'the same user is counted once');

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
SELECT throws_ok($$UPDATE public.integrations_twitch SET access_token_ciphertext = 'x'$$, '42501', NULL,
  'the owner cannot overwrite their Twitch token');
SELECT lives_ok('SELECT discord_username FROM public.integrations_discord', 'the owner still reads their Discord identity');
RESET ROLE;

SELECT ok(NOT has_any_column_privilege('anon', 'public.obs_instances', 'SELECT')
    AND NOT has_column_privilege('authenticated', 'public.obs_instances', 'vnc_password_ciphertext', 'SELECT'),
  'instance passwords are readable by neither anon nor authenticated');

-- user_state_definitions --------------------------------------------------------------------

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"54200000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT lives_ok($$INSERT INTO public.user_state_definitions (user_id, key, reset_policy) VALUES ('54200000-0000-4000-8000-0000000000a1', 'deaths', 'stream')$$,
  'the owner defines a reset policy for their key');
SELECT throws_ok($$INSERT INTO public.user_state_definitions (user_id, key, reset_policy) VALUES ('54200000-0000-4000-8000-0000000000a1', 'sys.stream_id', 'stream')$$,
  '42501', NULL, 'the owner cannot define a sys.* key');
SELECT throws_ok($$UPDATE public.user_state_definitions SET key = 'sys.deaths' WHERE key = 'deaths'$$,
  '42501', NULL, 'the owner cannot rename a definition into sys.*');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
