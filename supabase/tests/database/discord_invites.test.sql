-- Which invite link brings people in (20270228101500): discord_invite_stats(),
-- what stays of somebody who left, people who came in together, and what a link
-- does for who joins through it (20270315100000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(41);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5d600000-0000-4000-8000-0000000000a1', 'discord-invites@test.local', '{"provider":"email"}', '{}');
SELECT count(public.link_discord_server('95600000000000000' || n, '5d600000-0000-4000-8000-0000000000a1', 'Server', '9599'))
FROM generate_series(1, 3) n \gset ignored_
SET LOCAL ROLE service_role;

INSERT INTO public.discord_invite_links (guild_id, code, name, source) VALUES
  ('956000000000000001', 'youtube', 'YouTube', 'dashboard'),
  ('956000000000000001', 'twitch', 'Twitch panel', 'dashboard'),
  ('956000000000000001', 'unused', NULL, 'discord'),
  ('956000000000000001', 'voice1', NULL, 'voice'),
  ('956000000000000001', 'voice2', NULL, 'voice'),
  -- The same code in another server is another link.
  ('956000000000000002', 'youtube', 'Other', 'discord');
INSERT INTO public.discord_invite_joins (guild_id, code, discord_user_id, joined_at, left_at) VALUES
  ('956000000000000001', 'youtube', '1', now(), NULL),
  ('956000000000000001', 'youtube', NULL, now() - interval '1 day', now()),
  ('956000000000000001', 'youtube', NULL, now() - interval '40 days', now()),
  ('956000000000000001', 'twitch', '2', now() - interval '1 day', NULL),
  ('956000000000000001', 'twitch', '3', now() - interval '7 days', NULL),
  ('956000000000000001', 'voice1', '4', now(), NULL),
  ('956000000000000001', 'voice2', NULL, now(), now()),
  ('956000000000000001', NULL, '5', now(), NULL),
  -- A link whose own row is gone.
  ('956000000000000001', 'old', NULL, now() - interval '40 days', now()),
  ('956000000000000002', 'youtube', '1', now(), NULL);

SELECT results_eq($$SELECT * FROM public.discord_invite_stats('956000000000000001')$$, $$VALUES
  ('youtube', 'dashboard', 3::bigint, 1::bigint, 0::bigint),
  ('twitch', 'dashboard', 2, 2, 0),
  (NULL, 'voice', 2, 1, 0),
  (NULL, NULL, 1, 1, 0),
  ('old', NULL, 1, 0, 0)$$,
  'the link that brought most people first, voice links together, and the joins we could not tie to a link');
SELECT results_eq($$SELECT * FROM public.discord_invite_stats('956000000000000001', now() - interval '7 days')$$, $$VALUES
  ('twitch', 'dashboard', 2::bigint, 2::bigint, 0::bigint),
  ('youtube', 'dashboard', 2, 1, 0),
  (NULL, 'voice', 2, 1, 0),
  (NULL, NULL, 1, 1, 0)$$, 'since a date, that date included');
SELECT results_eq($$SELECT * FROM public.discord_invite_stats('956000000000000002')$$,
  $$VALUES ('youtube', 'discord', 1::bigint, 1::bigint, 0::bigint)$$, 'another server has its own numbers');
SELECT is_empty($$SELECT * FROM public.discord_invite_stats('956000000000000003')$$, 'a server without joins has none');

SELECT throws_ok($$INSERT INTO public.discord_invite_joins (guild_id, discord_user_id) VALUES ('956000000000000001', '1')$$,
  '23505', NULL, 'somebody can only be in a server once');
SELECT throws_ok($$UPDATE public.discord_invite_joins SET left_at = now() WHERE guild_id = '956000000000000001' AND discord_user_id = '1'$$,
  '23514', NULL, 'whoever leaves is not kept by name');
SELECT lives_ok($$UPDATE public.discord_invite_joins SET left_at = now(), discord_user_id = NULL
  WHERE guild_id = '956000000000000001' AND discord_user_id = '1'$$, 'leaving empties the person');
SELECT lives_ok($$INSERT INTO public.discord_invite_joins (guild_id, code, discord_user_id) VALUES ('956000000000000001', 'youtube', '1')$$,
  'and they can come back');
SELECT results_eq($$SELECT joined, still_here FROM public.discord_invite_stats('956000000000000001') WHERE code = 'youtube'$$,
  $$VALUES (4::bigint, 1::bigint)$$, 'which counts as a new join');

-- People who came in together through different links ------------------------------
-- Minute m of the evening is when person m joined. Person 5 left before it was
-- saved, 1 has a link, 9 is still unknown and 7 joined at the same moment elsewhere.

INSERT INTO public.discord_invite_links (guild_id, code, source) VALUES
  ('956000000000000003', 'bio', 'discord'), ('956000000000000003', 'panel', 'discord'),
  ('956000000000000003', 'talk1', 'voice'), ('956000000000000003', 'talk2', 'voice');
CREATE FUNCTION pg_temp.moment(m integer) RETURNS timestamptz LANGUAGE sql IMMUTABLE
  AS $$ SELECT timestamptz '2027-03-01 20:00:00.123+00' + make_interval(mins => m) $$;
CREATE FUNCTION pg_temp.moments(VARIADIC m integer[]) RETURNS timestamptz[] LANGUAGE sql IMMUTABLE
  AS $$ SELECT array_agg(pg_temp.moment(n)) FROM unnest(m) n $$;
CREATE FUNCTION pg_temp.stats(p_since integer DEFAULT 0) RETURNS TABLE (code text, source text, joined bigint, still_here bigint, in_crowds bigint)
  LANGUAGE sql AS $$ SELECT * FROM public.discord_invite_stats('956000000000000003', pg_temp.moment(p_since)) $$;
INSERT INTO public.discord_invite_joins (guild_id, code, discord_user_id, joined_at, left_at)
  SELECT '956000000000000003', CASE WHEN m = 1 THEN 'bio' END, CASE WHEN m <> 5 THEN m::text END, pg_temp.moment(m),
    CASE WHEN m = 5 THEN pg_temp.moment(6) END
  FROM generate_series(1, 9) m;
INSERT INTO public.discord_invite_joins (guild_id, discord_user_id, joined_at) VALUES ('956000000000000002', '7', pg_temp.moment(7));

SELECT ok(public.save_discord_invite_crowd('956000000000000003', pg_temp.moments(2, 3, 4, 5, 6), '{"bio": 2, "panel": 2, "talk1": 1}'),
  'a crowd is saved, also when somebody of them left already');
CREATE TEMP TABLE after_one_crowd ON COMMIT DROP AS SELECT * FROM pg_temp.stats();
SELECT results_eq('SELECT * FROM after_one_crowd', $$VALUES
  (NULL::text, NULL::text, 3::bigint, 3::bigint, 0::bigint),
  ('bio', 'discord', 3, 1, 2),
  ('panel', 'discord', 2, 0, 2),
  (NULL, 'voice', 1, 0, 1)$$,
  'it counts for its links, also for one with nothing else, and only who has no link in any way is unknown');
SELECT is((SELECT sum(joined) FROM pg_temp.stats()), 9::numeric, 'all lines together are all joins');

SELECT ok(NOT public.save_discord_invite_crowd('956000000000000003', pg_temp.moments(2, 3, 4, 5, 6), '{"bio": 2, "panel": 2, "talk1": 1}'),
  'the same crowd again is not');
SELECT ok(NOT public.save_discord_invite_crowd('956000000000000003', pg_temp.moments(5, 6, 7), '{"bio": 1, "panel": 1, "talk1": 1}'),
  'nor is one that shares people with it');
SELECT ok(NOT public.save_discord_invite_crowd('956000000000000003', pg_temp.moments(1, 7), '{"bio": 1, "panel": 1}'),
  'nor one with somebody whose link is known');
SELECT ok(NOT public.save_discord_invite_crowd('956000000000000003', pg_temp.moments(7, 10), '{"bio": 1, "panel": 1}'),
  'nor one with somebody whose join was not saved');
SELECT results_eq('SELECT * FROM pg_temp.stats()', 'SELECT * FROM after_one_crowd', 'none of these changed a number');
SELECT throws_ok($$SELECT public.save_discord_invite_crowd('956000000000000003', pg_temp.moments(7, 8), '{"bio": 2, "panel": 1}')$$,
  '22023', NULL, 'a crowd never has more people than joined');

SELECT ok(public.save_discord_invite_crowd('956000000000000003', pg_temp.moments(7, 8), '{"talk2": 1, "deleted": 1}'), 'the next crowd is saved');
SELECT results_eq('SELECT * FROM pg_temp.stats()', $$VALUES
  ('bio', 'discord', 3::bigint, 1::bigint, 2::bigint),
  ('panel', 'discord', 2, 0, 2),
  (NULL, 'voice', 2, 0, 2),
  (NULL, NULL, 1, 1, 0),
  ('deleted', NULL, 1, 0, 1)$$,
  'voice links are one line here too, and a link without a row of its own stays');
SELECT results_eq('SELECT * FROM pg_temp.stats(6)', $$VALUES
  ('bio', 'discord', 2::bigint, 0::bigint, 2::bigint),
  ('panel', 'discord', 2, 0, 2),
  (NULL, 'voice', 2, 0, 2),
  (NULL, NULL, 1, 1, 0),
  ('deleted', NULL, 1, 0, 1)$$,
  'a period that starts in the middle of a crowd has all of it, so nothing goes below zero');
SELECT is((SELECT sum(joined) FROM pg_temp.stats(7)), 3::numeric, 'and one that starts after it has none of it');

SELECT throws_ok($$UPDATE public.discord_invite_joins SET crowd_at = joined_at WHERE guild_id = '956000000000000003' AND code = 'bio'$$,
  '23514', NULL, 'somebody with a link is in no crowd');
SELECT results_eq($$SELECT * FROM public.discord_invite_stats('956000000000000002') WHERE code IS NULL$$,
  $$VALUES (NULL::text, NULL::text, 1::bigint, 1::bigint, 0::bigint)$$, 'a join of the same moment in another server is left alone');

-- Another evening: 20 and 21 came through the same link, and two crowds end in minute 31.
INSERT INTO public.discord_invite_joins (guild_id, discord_user_id, joined_at)
  SELECT '956000000000000003', m::text, pg_temp.moment(m) FROM unnest(ARRAY[20, 21, 30, 31]) m;
SELECT ok(public.save_discord_invite_crowd('956000000000000003', pg_temp.moments(20, 21), '{"panel": 2}'), 'people of whom the link is clear only later');
SELECT results_eq($$SELECT code, crowd_at FROM public.discord_invite_joins WHERE guild_id = '956000000000000003' AND joined_at = ANY (pg_temp.moments(20, 21))$$,
  $$VALUES ('panel', NULL::timestamptz), ('panel', NULL)$$, 'have that link themselves when it is the same one, so it is known who of them stayed');
SELECT public.save_discord_invite_crowd('956000000000000003', pg_temp.moments(30, 31), '{"bio": 1, "panel": 1}') \gset ignored_
INSERT INTO public.discord_invite_joins (guild_id, discord_user_id, joined_at) VALUES
  ('956000000000000003', '29', pg_temp.moment(29)), ('956000000000000003', '32', pg_temp.moment(31));
SELECT lives_ok($$SELECT public.save_discord_invite_crowd('956000000000000003', pg_temp.moments(29, 31), '{"bio": 1, "talk1": 1}')$$,
  'two crowds can end in the same millisecond');
SELECT results_eq('SELECT * FROM pg_temp.stats(29)', $$VALUES
  ('bio', 'discord', 2::bigint, 0::bigint, 2::bigint), ('panel', 'discord', 1, 0, 1), (NULL, 'voice', 1, 0, 1)$$, 'and then both count');

-- Two crowds with people who came in without a link: 40 to 43, and 50 to 52.
INSERT INTO public.discord_invite_joins (guild_id, discord_user_id, joined_at)
  SELECT '956000000000000003', m::text, pg_temp.moment(m) FROM unnest(ARRAY[40, 41, 42, 43, 50, 51, 52]) m;
SELECT throws_ok($$SELECT public.save_discord_invite_crowd('956000000000000003', pg_temp.moments(40, 41), '{}')$$,
  '22023', NULL, 'without any link there is no crowd to save');
SELECT ok(public.save_discord_invite_crowd('956000000000000003', pg_temp.moments(40, 41, 42, 43), '{"bio": 1, "panel": 1}'),
  'a crowd is saved when only some of them used a link');
SELECT ok(public.save_discord_invite_crowd('956000000000000003', pg_temp.moments(50, 51, 52), '{"bio": 2}'), 'also when that was one link');
SELECT is((SELECT count(*) FROM public.discord_invite_joins WHERE guild_id = '956000000000000003'
    AND joined_at = ANY (pg_temp.moments(50, 51, 52)) AND code IS NULL AND crowd_at = pg_temp.moment(52)),
  3::bigint, 'but then it is nobody''s own link: one of them came in without it');
SELECT results_eq('SELECT * FROM pg_temp.stats(43)', $$VALUES
  ('bio', 'discord', 3::bigint, 0::bigint, 3::bigint), (NULL, NULL, 3, 0, 3), ('panel', 'discord', 1, 0, 1)$$,
  'each link has the uses that were seen, and the rest is unknown');
SELECT results_eq('SELECT * FROM pg_temp.stats(44)', $$VALUES
  ('bio', 'discord', 2::bigint, 0::bigint, 2::bigint), (NULL, NULL, 1, 0, 1)$$, 'in every period');
SELECT is((SELECT sum(joined) FROM pg_temp.stats()),
  (SELECT count(*)::numeric FROM public.discord_invite_joins WHERE guild_id = '956000000000000003'), 'and all lines together are still all joins');

-- What a link does -----------------------------------------------------------------

INSERT INTO public.discord_invite_extras (guild_id, code, role_id, welcome_text) VALUES
  ('956000000000000001', 'youtube', '1', NULL), ('956000000000000001', 'twitch', NULL, 'Hi'), ('956000000000000002', 'youtube', '2', 'Hello');
SELECT throws_ok($$INSERT INTO public.discord_invite_extras (guild_id, code, role_id) VALUES ('956000000000000002', 'twitch', '1')$$,
  '23503', NULL, 'only a link of that server can do something');
SELECT throws_ok($$INSERT INTO public.discord_invite_extras (guild_id, code) VALUES ('956000000000000001', 'unused')$$,
  '23514', NULL, 'a link that does nothing has no row');
DELETE FROM public.discord_invite_links WHERE guild_id = '956000000000000001' AND code = 'youtube';
SELECT results_eq($$SELECT guild_id, code FROM public.discord_invite_extras ORDER BY 1$$,
  $$VALUES ('956000000000000001', 'twitch'), ('956000000000000002', 'youtube')$$, 'and it goes with its link');

RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT public.save_discord_invite_crowd('956000000000000003', '{}', '{}')$$, '42501', NULL, 'a signed-in user cannot save one');
SELECT throws_ok('SELECT * FROM public.discord_invite_extras', '42501', NULL, 'or read what a link does');
SELECT throws_ok($$DELETE FROM public.discord_invite_extras$$, '42501', NULL, 'or change it');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
