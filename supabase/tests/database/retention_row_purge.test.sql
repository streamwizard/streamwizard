-- 90-day retention (20261216223700): purge_rows_past_retention deletes whole
-- rows older than 90 days, trims setup_blocker_responses details, and keeps
-- everything newer. purge_backup_events now keeps 90 days instead of 180.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(17);

-- Grants -----------------------------------------------------------------------
SELECT ok(NOT has_function_privilege('anon', 'public.purge_rows_past_retention()', 'EXECUTE'), 'anon cannot run the purge');
SELECT ok(NOT has_function_privilege('authenticated', 'public.purge_rows_past_retention()', 'EXECUTE'), 'authenticated cannot run the purge');
SELECT ok(has_function_privilege('service_role', 'public.purge_rows_past_retention()', 'EXECUTE'), 'the service role can run the purge');
SELECT isnt_empty($$SELECT 1 FROM cron.job WHERE jobname = 'purge-rows-past-retention'$$, 'the daily job is scheduled');

-- Fixtures: one row past 90 days and one inside it, per table --------------------
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('52000000-0000-4000-8000-0000000000a1', 'retention-a@test.local', '{"provider":"email"}', '{}'),
  ('52000000-0000-4000-8000-0000000000b1', 'retention-b@test.local', '{"provider":"email"}', '{}'),
  ('52000000-0000-4000-8000-0000000000c1', 'retention-c@test.local', '{"provider":"email"}', '{}'),
  ('52000000-0000-4000-8000-0000000000d1', 'retention-d@test.local', '{"provider":"email"}', '{}');

INSERT INTO public.system_events (event_type, provider, created_at) VALUES
  ('swtest.old', 'system', now() - interval '91 days'),
  ('swtest.new', 'system', now() - interval '89 days');

INSERT INTO public.platform_events (event_type, created_at) VALUES
  ('swtest.old', now() - interval '91 days'),
  ('swtest.new', now() - interval '89 days');

INSERT INTO public.discord_settings_audit (guild_id, section, changed_by_discord_id, created_at) VALUES
  ('952000000000000001', 'welcome', 'old', now() - interval '91 days'),
  ('952000000000000001', 'welcome', 'new', now() - interval '89 days');

INSERT INTO public.alert_events (rule_id, env, event_type, created_at) VALUES
  ('swtest.old', 'dev', 'fired', now() - interval '91 days'),
  ('swtest.new', 'dev', 'fired', now() - interval '89 days');

INSERT INTO public.feedback (user_id, category, priority, title, description, created_at)
SELECT '52000000-0000-4000-8000-0000000000a1', c, p, t, 'Retention test feedback', d
FROM (SELECT (enum_range(NULL::public.feedback_category))[1] AS c, (enum_range(NULL::public.feedback_priority))[1] AS p) e,
  (VALUES ('swtest old', now() - interval '91 days'), ('swtest new', now() - interval '89 days')) v(t, d);

INSERT INTO public.obs_beta_feedback (user_id, status, submitted_at, updated_at) VALUES
  ('52000000-0000-4000-8000-0000000000a1', 'submitted', now() - interval '91 days', now() - interval '91 days'),
  ('52000000-0000-4000-8000-0000000000b1', 'draft', NULL, now() - interval '89 days'),
  ('52000000-0000-4000-8000-0000000000c1', 'draft', NULL, now() - interval '91 days');

INSERT INTO public.setup_blocker_responses (user_id, answer, details, answered_at) VALUES
  ('52000000-0000-4000-8000-0000000000a1', 'other', 'old details', now() - interval '91 days'),
  ('52000000-0000-4000-8000-0000000000b1', 'other', 'new details', now() - interval '89 days');

INSERT INTO public.backup_events (dedupe_key, event_type, occurred_at, severity, source, title, received_at) VALUES
  ('swtest-old', 'swtest', now() - interval '91 days', 'info', 'swtest', 'old', now() - interval '91 days'),
  ('swtest-new', 'swtest', now() - interval '89 days', 'info', 'swtest', 'new', now() - interval '89 days');

SET LOCAL ROLE service_role;
SELECT lives_ok('SELECT public.purge_rows_past_retention()', 'the purge runs as the service role');
SELECT lives_ok('SELECT public.purge_backup_events()', 'the backup event purge runs');
RESET ROLE;

-- Results ------------------------------------------------------------------------
SELECT results_eq($$SELECT event_type FROM public.system_events WHERE event_type LIKE 'swtest.%'$$,
  ARRAY['swtest.new'], 'system_events: only the row inside 90 days stays');
SELECT results_eq($$SELECT event_type FROM public.platform_events WHERE event_type LIKE 'swtest.%'$$,
  ARRAY['swtest.new'], 'platform_events: only the row inside 90 days stays');
SELECT results_eq($$SELECT changed_by_discord_id FROM public.discord_settings_audit WHERE guild_id = '952000000000000001'$$,
  ARRAY['new'], 'discord_settings_audit: only the row inside 90 days stays');
SELECT results_eq($$SELECT rule_id FROM public.alert_events WHERE rule_id LIKE 'swtest.%'$$,
  ARRAY['swtest.new'], 'alert_events: only the row inside 90 days stays');
SELECT results_eq($$SELECT title FROM public.feedback WHERE title LIKE 'swtest%'$$,
  ARRAY['swtest new'], 'feedback: only the row inside 90 days stays');
SELECT results_eq($$SELECT user_id FROM public.obs_beta_feedback WHERE user_id::text LIKE '52000000-%' ORDER BY user_id$$,
  ARRAY['52000000-0000-4000-8000-0000000000b1'::uuid], 'obs_beta_feedback: rows last written over 90 days ago go, drafts too');
SELECT results_eq($$SELECT details FROM public.setup_blocker_responses WHERE user_id = '52000000-0000-4000-8000-0000000000a1'$$,
  ARRAY[NULL::text], 'setup_blocker_responses: old typed details are cleared');
SELECT results_eq($$SELECT answer FROM public.setup_blocker_responses WHERE user_id = '52000000-0000-4000-8000-0000000000a1'$$,
  ARRAY['other'], 'setup_blocker_responses: the row and its chosen answer stay, so the card stays closed');
SELECT results_eq($$SELECT details FROM public.setup_blocker_responses WHERE user_id = '52000000-0000-4000-8000-0000000000b1'$$,
  ARRAY['new details'], 'setup_blocker_responses: recent details stay');
SELECT results_eq($$SELECT title FROM public.backup_events WHERE source = 'swtest'$$,
  ARRAY['new'], 'backup_events: kept for 90 days, not 180');
SELECT is((SELECT count(*)::int FROM public.setup_blocker_responses WHERE user_id::text LIKE '52000000-%'), 2,
  'setup_blocker_responses rows are not deleted');

SELECT * FROM finish();
ROLLBACK;
