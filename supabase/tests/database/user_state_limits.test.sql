-- user_states: the 200-key cap counts new keys only, and a value is limited by
-- the length of its text (20261231170000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(13);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5f200000-0000-4000-8000-0000000000a1', 'sw-state-limits-a@test.local', '{"provider":"email"}', '{}'),
  ('5f200000-0000-4000-8000-0000000000b1', 'sw-state-limits-b@test.local', '{"provider":"email"}', '{}');

SELECT ok(NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.enforce_user_state_key_cap()'::regprocedure),
  'the key cap is security invoker');

-- The owner ------------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"5f200000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

-- Value size: the app's own limit is 8192 bytes of compact JSON.
SELECT lives_ok(
  $$INSERT INTO public.user_states (user_id, key, value)
    VALUES ('5f200000-0000-4000-8000-0000000000a1', 'big_text', to_jsonb(repeat('x', 8000)))$$,
  'a value just under the app''s limit is stored');
SELECT lives_ok(
  $$INSERT INTO public.user_states (user_id, key, value)
    VALUES ('5f200000-0000-4000-8000-0000000000a1', 'big_list',
      (SELECT jsonb_agg(1) FROM generate_series(1, 4000)))$$,
  'a list that is 8 KB as compact JSON is stored, though its jsonb text is longer');
SELECT throws_ok(
  $$INSERT INTO public.user_states (user_id, key, value)
    VALUES ('5f200000-0000-4000-8000-0000000000a1', 'huge_text', to_jsonb(repeat('x', 600000)))$$,
  '23514', NULL, 'a large value is refused, however well it compresses');
SELECT throws_ok(
  $$UPDATE public.user_states SET value = to_jsonb(repeat('x', 600000)) WHERE key = 'big_text'$$,
  '23514', NULL, 'and so is an update to one');
SELECT throws_ok(
  $$INSERT INTO public.user_states (user_id, key, value)
    VALUES ('5f200000-0000-4000-8000-0000000000a1', 'huge_number', '1e100000'::jsonb)$$,
  '23514', NULL, 'a number that is short to write and long to store is refused');
SELECT throws_ok(
  $$INSERT INTO public.user_state_definitions (user_id, key, reset_policy, reset_value)
    VALUES ('5f200000-0000-4000-8000-0000000000a1', 'big_reset', 'stream', to_jsonb(repeat('x', 600000)))$$,
  '23514', NULL, 'a large reset value is refused');
SELECT lives_ok(
  $$INSERT INTO public.user_state_definitions (user_id, key, reset_policy, reset_value)
    VALUES ('5f200000-0000-4000-8000-0000000000a1', 'deaths', 'stream', '0')$$,
  'an ordinary reset value is stored');

-- The key cap: fill up to 200 keys (two exist already).
SELECT lives_ok(
  $$INSERT INTO public.user_states (user_id, key, value)
    SELECT '5f200000-0000-4000-8000-0000000000a1', 'k' || g, '1' FROM generate_series(1, 198) g$$,
  'a user stores 200 keys');
SELECT throws_ok(
  $$INSERT INTO public.user_states (user_id, key, value) VALUES ('5f200000-0000-4000-8000-0000000000a1', 'one_more', '1')$$,
  '23514', 'user_states key limit reached (200)', 'the 201st key is refused');
SELECT lives_ok(
  $$INSERT INTO public.user_states (user_id, key, value) VALUES ('5f200000-0000-4000-8000-0000000000a1', 'k1', '2')
    ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value$$,
  'at 200 keys, an upsert of an existing key still works');
SELECT results_eq(
  $$SELECT (public.apply_user_state_op('5f200000-0000-4000-8000-0000000000a1', 'k2', 'increment', '5'))->>'value'$$,
  ARRAY['6'], 'at 200 keys, the state RPC still updates an existing key');

-- Another user is not affected by A's count.
SET LOCAL "request.jwt.claims" TO '{"sub":"5f200000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT lives_ok(
  $$INSERT INTO public.user_states (user_id, key, value) VALUES ('5f200000-0000-4000-8000-0000000000b1', 'deaths', '0')$$,
  'another user''s keys are counted on their own');

SELECT * FROM finish();
ROLLBACK;
