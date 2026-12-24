-- integrations_twitch.login_refused_at (20270225100000): who reads it, who
-- can't write it, and that storing another refresh token clears it.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(8);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('83500000-0000-4000-8000-0000000000a1', 'sw835-a@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9835000001","nickname":"sw835_streamer_a"}'),
  ('83500000-0000-4000-8000-0000000000b1', 'sw835-b@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9835000002","nickname":"sw835_streamer_b"}');
UPDATE public.integrations_twitch SET refresh_token_ciphertext = 'first' WHERE twitch_user_id LIKE '98350000%';
UPDATE public.integrations_twitch SET login_refused_at = now() WHERE twitch_user_id LIKE '98350000%';

SELECT is((SELECT count(*)::int FROM public.integrations_twitch WHERE twitch_user_id LIKE '98350000%' AND login_refused_at IS NOT NULL),
  2, 'a refusal can be stored');

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"83500000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT results_eq('SELECT login_refused_at IS NOT NULL FROM public.integrations_twitch', ARRAY[true],
  'a user reads their own refusal and nobody else''s');
SELECT throws_ok('UPDATE public.integrations_twitch SET login_refused_at = NULL', '42501', NULL,
  'a user cannot clear it');
RESET ROLE;

UPDATE public.integrations_twitch SET twitch_scopes = '{clips:edit}', refresh_token_ciphertext = 'first' WHERE twitch_user_id = '9835000001';
SELECT isnt((SELECT login_refused_at FROM public.integrations_twitch WHERE twitch_user_id = '9835000001'), NULL,
  'an update that keeps the refresh token keeps it');
UPDATE public.integrations_twitch SET refresh_token_ciphertext = NULL WHERE twitch_user_id = '9835000001';
SELECT isnt((SELECT login_refused_at FROM public.integrations_twitch WHERE twitch_user_id = '9835000001'), NULL,
  'removing the refresh token keeps it');
UPDATE public.integrations_twitch SET refresh_token_ciphertext = 'second' WHERE twitch_user_id = '9835000001';
SELECT is((SELECT login_refused_at FROM public.integrations_twitch WHERE twitch_user_id = '9835000001'), NULL,
  'storing another refresh token clears it');
SELECT isnt((SELECT login_refused_at FROM public.integrations_twitch WHERE twitch_user_id = '9835000002'), NULL,
  'another account keeps its own');

SELECT ok(NOT has_function_privilege('authenticated', 'public.clear_twitch_login_refused()', 'EXECUTE'),
  'the trigger function is not callable');

SELECT * FROM finish();
ROLLBACK;
