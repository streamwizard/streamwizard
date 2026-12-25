-- Which streams are in one recap, and when it goes out (20270228102700):
-- save_discord_recap_part() and what claim_discord_recap_posts() finds out
-- itself. In every order, also when a start or an end never came in.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(24);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5d410000-0000-4000-8000-0000000000a1', 'discord-recap-a@test.local', '{"provider":"email"}', '{}'),
  ('5d410000-0000-4000-8000-0000000000b1', 'discord-recap-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.integrations (user_id) VALUES
  ('5d410000-0000-4000-8000-0000000000a1'), ('5d410000-0000-4000-8000-0000000000b1') ON CONFLICT DO NOTHING;
INSERT INTO public.integrations_twitch (user_id, twitch_username, twitch_user_id, token_expires_at) VALUES
  ('5d410000-0000-4000-8000-0000000000a1', 'ann', '954100001', now()),
  ('5d410000-0000-4000-8000-0000000000b1', 'bob', '954100002', now());
INSERT INTO public.user_subscriptions (user_id, plan_id, status) VALUES
  ('5d410000-0000-4000-8000-0000000000a1', 'discord_bot_invite', 'active'),
  ('5d410000-0000-4000-8000-0000000000b1', 'discord_bot_invite', 'active');
-- 1 is Ann's, 2 is Bob's and has the recap switched off.
SELECT count(public.link_discord_server('95410000000000000' || n, u::uuid, 'Server', '9599'))
FROM (VALUES (1, '5d410000-0000-4000-8000-0000000000a1'), (2, '5d410000-0000-4000-8000-0000000000b1')) s(n, u) \gset ignored_
UPDATE public.discord_server_settings SET recap_enabled = true WHERE guild_id = '954100000000000001';

-- What rest-api writes when a stream starts and ends, before it calls the
-- function under test. All times are minutes ago.
CREATE FUNCTION pg_temp.goes_live(p_stream_id text, p_ago integer, p_channel text DEFAULT '954100001') RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.vods (stream_id, broadcaster_id, started_at) VALUES (p_stream_id, p_channel, now() - p_ago * interval '1 minute')
    ON CONFLICT (stream_id) DO NOTHING;
  INSERT INTO public.broadcaster_live_status (broadcaster_id, broadcaster_name, stream_id, is_live, stream_started_at)
    VALUES (p_channel, 'Channel', p_stream_id, true, now() - p_ago * interval '1 minute')
    ON CONFLICT (broadcaster_id) DO UPDATE
    SET stream_id = excluded.stream_id, is_live = true, stream_started_at = excluded.stream_started_at, stream_ended_at = NULL;
$$;
CREATE FUNCTION pg_temp.goes_off(p_ago integer, p_channel text DEFAULT '954100001') RETURNS void LANGUAGE sql AS $$
  UPDATE public.broadcaster_live_status SET is_live = false, stream_ended_at = now() - p_ago * interval '1 minute' WHERE broadcaster_id = p_channel;
$$;
CREATE FUNCTION pg_temp.watched(p_stream_id text, p_ago integer) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.stream_viewer_counts (stream_id, broadcaster_id, viewer_count, recorded_at, offset_seconds)
    VALUES (p_stream_id, '954100001', 1, now() - p_ago * interval '1 minute', 0);
$$;
CREATE FUNCTION pg_temp.written(p_stream_id text) RETURNS void LANGUAGE sql AS $$
  SELECT public.save_discord_recap_part('954100000000000001', p_stream_id);
$$;
-- The recaps as "parts due", with the time in minutes from now, or "held".
CREATE FUNCTION pg_temp.recaps() RETURNS SETOF text LANGUAGE sql AS $$
  SELECT array_to_string(stream_ids, '+') || ' ' || CASE WHEN state <> 'waiting' THEN state
    WHEN due_at > now() + interval '1 day' THEN 'held' ELSE round(extract(epoch FROM due_at - now()) / 60)::text END
  FROM public.discord_recap_posts WHERE guild_id LIKE '95410000000000000_' ORDER BY created_at, stream_id;
$$;
CREATE FUNCTION pg_temp.start_over() RETURNS void LANGUAGE sql AS $$
  DELETE FROM public.discord_recap_posts WHERE guild_id LIKE '95410000000000000_';
  DELETE FROM public.broadcaster_live_status WHERE broadcaster_id LIKE '95410000%';
  DELETE FROM public.stream_viewer_counts WHERE broadcaster_id LIKE '95410000%';
  DELETE FROM public.vods WHERE broadcaster_id LIKE '95410000%';
$$;
CREATE FUNCTION pg_temp.a_pass() RETURNS SETOF text LANGUAGE sql AS $$
  SELECT array_to_string(stream_ids, '+') FROM public.claim_discord_recap_posts();
$$;

-- One stream ------------------------------------------------------------------------

SELECT pg_temp.goes_live('s1', 60), pg_temp.written('s1');
SELECT results_eq('SELECT pg_temp.recaps()', ARRAY['s1 held'], 'a recap is held while its stream is on');
SELECT pg_temp.goes_off(5);
SELECT is_empty('SELECT pg_temp.a_pass()', 'the end is found without anybody telling, and it is not time yet');
SELECT results_eq('SELECT pg_temp.recaps()', ARRAY['s1 17'], 'it is due 22 minutes after the end');
SELECT pg_temp.written('s1'), pg_temp.written('s1');
SELECT results_eq('SELECT pg_temp.recaps()', ARRAY['s1 17'], 'saying it again changes nothing');
SELECT pg_temp.written('954100 unknown');
SELECT results_eq('SELECT pg_temp.recaps()', ARRAY['s1 17'], 'a stream nothing is known about gets no recap');

-- A stream that dropped ----------------------------------------------------------------

SELECT pg_temp.goes_live('s2', 3), pg_temp.written('s2');
SELECT results_eq('SELECT pg_temp.recaps()', ARRAY['s1+s2 held'], 'the next part joins and holds it');
-- A part that is over before anybody wrote down that it started.
SELECT pg_temp.goes_off(2), pg_temp.goes_live('s3', 1), pg_temp.goes_off(0), pg_temp.written('s3');
SELECT results_eq('SELECT pg_temp.recaps()', ARRAY['s1+s2+s3 22'], 'a very short part joins, and doesn''t hold it for days');
SELECT pg_temp.goes_live('s3', 1), pg_temp.a_pass();
SELECT results_eq('SELECT pg_temp.recaps()', ARRAY['s1+s2+s3 held'], 'one that comes back with the id it had holds it again');

SELECT pg_temp.start_over();
SELECT pg_temp.goes_live('s1', 60), pg_temp.goes_off(20), pg_temp.goes_live('s2', 10);
SELECT pg_temp.written('s2'), pg_temp.written('s1');
SELECT results_eq('SELECT pg_temp.recaps()', ARRAY['s1+s2 held'], 'parts that are written down in the wrong order are one recap, in the right order');

SELECT pg_temp.start_over();
SELECT pg_temp.goes_live('s1', 120), pg_temp.written('s1'), pg_temp.goes_off(60), pg_temp.a_pass();
SELECT pg_temp.goes_live('s2', 30), pg_temp.written('s2');
SELECT results_eq('SELECT pg_temp.recaps()', ARRAY['s1 sending', 's2 held'], 'a stream after a longer break has its own');

SELECT pg_temp.start_over();
SELECT pg_temp.goes_live('s1', 120), pg_temp.written('s1'), pg_temp.goes_off(1);
UPDATE public.discord_recap_posts SET stream_ids = ARRAY(SELECT 's1' UNION ALL SELECT 'part' || n FROM generate_series(1, 49) n) WHERE stream_id = 's1';
SELECT pg_temp.goes_live('s2', 0), pg_temp.written('s2');
SELECT is((SELECT count(*)::int FROM pg_temp.recaps()), 2, 'part 51 starts a new recap');

SELECT pg_temp.start_over();
SELECT pg_temp.goes_live('s1', 60), pg_temp.written('s1');
SELECT pg_temp.goes_live('other', 5, '954100002'), pg_temp.written('other');
SELECT results_eq('SELECT pg_temp.recaps()', ARRAY['other held', 's1 held'], 'a stream of another channel never joins');

-- What nobody told us --------------------------------------------------------------------

SELECT pg_temp.start_over();
SELECT pg_temp.goes_live('s1', 60);
SELECT is_empty('SELECT pg_temp.a_pass()', 'a stream whose start never came in is found while it is on');
SELECT results_eq('SELECT pg_temp.recaps()', ARRAY['s1 held'], 'and has a recap from then on');
-- The end of s1 is lost, and s2 is on before anybody noticed.
SELECT pg_temp.watched('s1', 14), pg_temp.goes_live('s2', 8), pg_temp.written('s2');
SELECT results_eq('SELECT pg_temp.recaps()', ARRAY['s1+s2 held'], 'a part whose end never came in is in the recap');

SELECT pg_temp.start_over();
SELECT pg_temp.goes_live('s1', 600), pg_temp.written('s1'), pg_temp.watched('s1', 300), pg_temp.goes_live('s2', 8), pg_temp.written('s2');
SELECT results_eq('SELECT pg_temp.recaps()', ARRAY['s1 held', 's2 held'], 'but a stream from hours before is another one');
SELECT results_eq('SELECT pg_temp.a_pass()', ARRAY['s1'], 'which goes out as soon as we see that it is over');

SELECT pg_temp.start_over();
SELECT pg_temp.goes_live('s1', 2000), pg_temp.written('s1'), pg_temp.goes_off(1500);
UPDATE public.discord_server_settings SET recap_enabled = false WHERE guild_id = '954100000000000001';
SELECT is_empty('SELECT pg_temp.a_pass()', 'nothing goes out in a server that switched it off');
UPDATE public.discord_server_settings SET recap_enabled = true WHERE guild_id = '954100000000000001';
SELECT is_empty('SELECT pg_temp.a_pass()', 'nor yesterday''s stream when it is switched on again');
SELECT results_eq('SELECT pg_temp.recaps()', ARRAY['s1 -1478'], 'because its end was seen meanwhile');

SELECT pg_temp.start_over();
SELECT pg_temp.goes_live('bobs', 60, '954100002'), pg_temp.a_pass();
SELECT is_empty('SELECT pg_temp.recaps()', 'a server that doesn''t want one gets none');

-- Only rest-api ---------------------------------------------------------------------------

SELECT ok(NOT has_function_privilege('authenticated', 'public.save_discord_recap_part(text, text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.save_discord_recap_part(text, text)', 'EXECUTE'), 'nobody with an account can call it');
SELECT ok(has_function_privilege('service_role', 'public.save_discord_recap_part(text, text)', 'EXECUTE'), 'rest-api can');
SELECT ok(prosrc LIKE '%pg_advisory_xact_lock%', 'two parts of one server never at the same moment')
FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'save_discord_recap_part';

SELECT * FROM finish();
ROLLBACK;
