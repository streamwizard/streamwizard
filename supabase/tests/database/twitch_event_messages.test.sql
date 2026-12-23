-- twitch_event_messages (20270225100100): one delivery per message, for the
-- service role only, and gone after a day.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(9);

SELECT ok(NOT has_table_privilege('anon', 'public.twitch_event_messages', 'SELECT, INSERT, UPDATE, DELETE'), 'anon has no access');
SELECT ok(NOT has_table_privilege('authenticated', 'public.twitch_event_messages', 'SELECT, INSERT, UPDATE, DELETE'), 'authenticated has no access');
SELECT ok(NOT has_function_privilege('service_role', 'public.purge_twitch_event_messages()', 'EXECUTE'), 'only the job purges');
SELECT isnt_empty($$SELECT 1 FROM cron.job WHERE jobname = 'purge-twitch-event-messages'$$, 'the job is scheduled');

SET LOCAL ROLE service_role;
SELECT results_eq($$INSERT INTO public.twitch_event_messages (message_id) VALUES ('sw871-a')
    ON CONFLICT (message_id) DO NOTHING RETURNING message_id$$, ARRAY['sw871-a'], 'the first delivery gets its row back');
SELECT is_empty($$INSERT INTO public.twitch_event_messages (message_id) VALUES ('sw871-a')
    ON CONFLICT (message_id) DO NOTHING RETURNING message_id$$, 'the second gets nothing');
RESET ROLE;

INSERT INTO public.twitch_event_messages (message_id, received_at) VALUES
  ('sw871-old', now() - interval '25 hours'), ('sw871-recent', now() - interval '23 hours');
SELECT lives_ok('SELECT public.purge_twitch_event_messages()', 'the purge runs');
SELECT is_empty($$SELECT 1 FROM public.twitch_event_messages WHERE message_id = 'sw871-old'$$, 'an id older than a day goes');
SELECT results_eq($$SELECT message_id FROM public.twitch_event_messages WHERE message_id LIKE 'sw871-%' ORDER BY 1$$,
  ARRAY['sw871-a', 'sw871-recent'], 'a younger one stays');

SELECT * FROM finish();
ROLLBACK;
