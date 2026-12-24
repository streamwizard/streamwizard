-- How far a live session's delay may grow (20270227100100): create_live_session
-- stores and returns p_latency_max_ms, default NULL, and refuses one below
-- p_latency_ms, above 10000 or without p_latency_ms; the column check holds the
-- same for direct writes.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(8);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5e393000-0000-4000-8000-0000000000a1', 'latency-max@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key_hash, stream_key_prefix) VALUES
  ('5e393000-0000-4000-8000-0000000000a2', '5e393000-0000-4000-8000-0000000000a1', repeat('a', 64), 'aaaaaaaa');

CREATE FUNCTION pg_temp.open_live(p_wire text, p_latency integer, p_max integer)
RETURNS SETOF integer LANGUAGE sql AS $$
  SELECT s.latency_max_ms FROM public.create_live_session(
    '5e393000-0000-4000-8000-0000000000a1', '5e393000-0000-4000-8000-0000000000a2', repeat('a', 64), p_wire,
    'ct', 'iv', 'tag', 1::smallint, NULL, 86400, p_latency, NULL, p_max) s
$$;
GRANT EXECUTE ON FUNCTION pg_temp.open_live(text, integer, integer) TO service_role;

SET LOCAL ROLE service_role;
SELECT results_eq($$SELECT pg_temp.open_live('39300000000000a1', 2000, 10000)$$,
  ARRAY[10000], 'the ceiling is returned');
SELECT is((SELECT latency_max_ms FROM public.live_sessions WHERE wire_id = '39300000000000a1'),
  10000, 'the ceiling is stored');
SELECT results_eq($$SELECT pg_temp.open_live('39300000000000a2', 2000, NULL)$$,
  ARRAY[NULL::integer], 'no ceiling: the delay doesn''t grow');
SELECT results_eq($$SELECT pg_temp.open_live('39300000000000a3', 2000, 2000)$$,
  ARRAY[2000], 'a ceiling equal to the budget is allowed');
SELECT throws_ok($$SELECT pg_temp.open_live('39300000000000a4', 2000, 1999)$$,
  '22023', NULL, 'a ceiling below the budget is refused');
SELECT throws_ok($$SELECT pg_temp.open_live('39300000000000a5', 2000, 10001)$$,
  '22023', NULL, 'a ceiling above 10000 ms is refused');
SELECT throws_ok($$SELECT pg_temp.open_live('39300000000000a6', NULL, 5000)$$,
  '22023', NULL, 'a ceiling without a budget is refused');
RESET ROLE;

SELECT throws_ok($$UPDATE public.live_sessions SET latency_max_ms = 1000 WHERE wire_id = '39300000000000a1'$$,
  '23514', NULL, 'the column check refuses a ceiling below latency_ms');

SELECT * FROM finish();
ROLLBACK;
