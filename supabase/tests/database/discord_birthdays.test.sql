-- Birthdays in streamers' servers (20270310100000): only dates that exist, who
-- is due on a day, and which morning posts are handed out.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(35);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('95900000-0000-4000-8000-0000000000a1', 'discord-birthdays-a@test.local', '{"provider":"email"}', '{}'),
  ('95900000-0000-4000-8000-0000000000c1', 'discord-birthdays-c@test.local', '{"provider":"email"}', '{}'),
  ('95900000-0000-4000-8000-0000000000b1', 'discord-birthdays-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.user_subscriptions (user_id, plan_id, status)
  VALUES ('95900000-0000-4000-8000-0000000000a1', 'discord_bot_invite', 'active'),
    ('95900000-0000-4000-8000-0000000000c1', 'discord_bot_invite', 'active');
-- 1 to 4 may start things, 5 has no plan.
SELECT count(public.link_discord_server('95900000000000000' || n, u::uuid, 'Server', '9599'))
FROM (VALUES (1, '95900000-0000-4000-8000-0000000000a1'), (2, '95900000-0000-4000-8000-0000000000a1'),
  (3, '95900000-0000-4000-8000-0000000000a1'), (4, '95900000-0000-4000-8000-0000000000c1'),
  (5, '95900000-0000-4000-8000-0000000000b1')) s(n, u) \gset ignored_

-- A time zone where it is noon now, whenever this test runs.
CREATE FUNCTION pg_temp.noon_zone() RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN h = 12 THEN 'UTC' WHEN h < 12 THEN 'Etc/GMT-' || (12 - h) ELSE 'Etc/GMT+' || (h - 12) END
  FROM (SELECT extract(hour FROM now() AT TIME ZONE 'UTC')::integer AS h) clock
$$;
CREATE FUNCTION pg_temp.today() RETURNS date LANGUAGE sql AS $$ SELECT (now() AT TIME ZONE pg_temp.noon_zone())::date $$;
CREATE FUNCTION pg_temp.fill_in(p_server integer, p_user text, p_date date) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.discord_birthdays (guild_id, discord_user_id, month, day)
  VALUES ('95900000000000000' || p_server, p_user, extract(month FROM p_date), extract(day FROM p_date))
$$;
CREATE FUNCTION pg_temp.claimed() RETURNS SETOF text LANGUAGE sql AS $$
  SELECT right(guild_id, 1) || ' ' || kind FROM public.claim_discord_birthday_posts() ORDER BY 1
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated, service_role;
UPDATE public.discord_server_settings
  SET birthdays_enabled = true, birthday_channel_id = '1', birthday_time_zone = pg_temp.noon_zone(), birthday_hour = 12
  WHERE guild_id LIKE '95900000000000000_';

-- Who may touch it -----------------------------------------------------------------------

SELECT ok(NOT has_table_privilege(role, 'public.' || name, 'SELECT, INSERT, UPDATE, DELETE'), role || ' cannot touch ' || name)
FROM (VALUES ('anon'), ('authenticated')) r(role), (VALUES ('discord_birthdays'), ('discord_birthday_posts')) t(name);
SELECT ok(NOT has_function_privilege('authenticated', name, 'EXECUTE'), 'a signed-in user cannot call ' || name)
FROM (VALUES ('public.claim_discord_birthday_posts(integer)'), ('public.due_discord_birthdays(text, date)')) f(name);

SET LOCAL ROLE service_role;

-- Dates --------------------------------------------------------------------------------------

SELECT lives_ok($$INSERT INTO public.discord_birthdays (guild_id, discord_user_id, month, day) VALUES ('959000000000000001', '1', 2, 29)$$, '29 February exists');
SELECT throws_ok(format($$INSERT INTO public.discord_birthdays (guild_id, discord_user_id, month, day) VALUES ('959000000000000001', '2', %s, %s)$$, month, day),
  '23514', NULL, day || '/' || month || ' does not')
FROM (VALUES (2, 30), (4, 31), (13, 1), (1, 0), (1, 32)) d(month, day);
SELECT throws_ok($$INSERT INTO public.discord_birthdays (guild_id, discord_user_id, month, day) VALUES ('959000000000000001', '1', 5, 5)$$,
  '23505', NULL, 'one birthday per person and server');
SELECT throws_ok($$UPDATE public.discord_server_settings SET birthday_time_zone = 'Mars/Olympus' WHERE guild_id = '959000000000000001'$$,
  '22023', NULL, 'a time zone that does not exist is refused');

-- Whose day it is -----------------------------------------------------------------------------

INSERT INTO public.discord_birthdays (guild_id, discord_user_id, month, day, created_at) VALUES
  ('959000000000000001', '28', 2, 28, now() + interval '1 second'), ('959000000000000001', '3', 3, 1, now());
SELECT results_eq($$SELECT public.due_discord_birthdays('959000000000000001', '2028-02-29')$$, ARRAY['1'], 'on 29 February in a leap year');
SELECT results_eq($$SELECT public.due_discord_birthdays('959000000000000001', '2028-02-28')$$, ARRAY['28'], 'and not a day early then');
SELECT results_eq($$SELECT public.due_discord_birthdays('959000000000000001', '2027-02-28')$$, ARRAY['1', '28'], 'on the 28th in another year');
SELECT results_eq($$SELECT public.due_discord_birthdays('959000000000000001', '2027-03-01')$$, ARRAY['3'], 'and not again on 1 March');
UPDATE public.discord_birthdays SET celebrated_year = 2027 WHERE discord_user_id = '3';
UPDATE public.discord_birthdays SET month = 6, day = 1 WHERE discord_user_id = '3';
SELECT is_empty($$SELECT public.due_discord_birthdays('959000000000000001', '2027-06-01')$$, 'another date does not make it twice a year');
SELECT results_eq($$SELECT public.due_discord_birthdays('959000000000000001', '2028-06-01')$$, ARRAY['3'], 'the year after counts again');
DELETE FROM public.discord_birthdays;

-- The morning posts -----------------------------------------------------------------------------

SELECT is_empty('SELECT pg_temp.claimed()', 'without a birthday there is nothing to post');
SELECT pg_temp.fill_in(server, '10', pg_temp.today()) FROM generate_series(1, 5) server;
SELECT pg_temp.fill_in(1, '11', pg_temp.today() + 1);
UPDATE public.discord_server_settings SET birthday_hour = 13 WHERE guild_id = '959000000000000002';
UPDATE public.discord_server_settings SET birthdays_enabled = false WHERE guild_id = '959000000000000003';
UPDATE public.discord_server_settings SET birthday_channel_id = NULL WHERE guild_id = '959000000000000004';
SELECT results_eq('SELECT pg_temp.claimed()', ARRAY['1 birthdays'], 'not before the hour, not switched off, not without a channel or a plan');
SELECT is_empty('SELECT pg_temp.claimed()', 'and nothing is handed out twice');
SELECT is((SELECT day FROM public.discord_birthday_posts), pg_temp.today(), 'it is about today in the time zone of the server');
UPDATE public.discord_server_settings SET birthday_hour = 0 WHERE guild_id = '959000000000000002';
SELECT results_eq('SELECT pg_temp.claimed()', ARRAY['2 birthdays'], 'an hour that has passed already still counts today');

UPDATE public.discord_birthday_posts SET claimed_at = now() - interval '1 minute', first_tried_at = now() - interval '2 minutes' WHERE guild_id = '959000000000000001';
SELECT results_eq('SELECT pg_temp.claimed()', ARRAY['1 birthdays'], 'a claim nobody finished comes back');
SELECT is((SELECT first_tried_at FROM public.discord_birthday_posts WHERE guild_id = '959000000000000001'), now() - interval '2 minutes',
  'with when it was tried first');

-- It is up: ten minutes later there can be another one, for who filled it in since.
UPDATE public.discord_birthday_posts SET claimed_at = NULL, first_tried_at = NULL, posts = 1, next_try_at = now() + interval '10 minutes' WHERE guild_id = '959000000000000001';
UPDATE public.discord_birthdays SET celebrated_year = extract(year FROM pg_temp.today()) WHERE guild_id = '959000000000000001' AND discord_user_id = '10';
SELECT pg_temp.fill_in(1, '12', pg_temp.today());
SELECT is_empty('SELECT pg_temp.claimed()', 'somebody who fills it in on the day itself waits a moment');
UPDATE public.discord_birthday_posts SET next_try_at = now() WHERE guild_id = '959000000000000001';
SELECT results_eq('SELECT pg_temp.claimed()', ARRAY['1 birthdays'], 'and then gets a post too');
SELECT is((SELECT posts FROM public.discord_birthday_posts WHERE guild_id = '959000000000000001'), 1::smallint, 'which is the second one of the day');

-- The day before was never finished, and it had all its posts.
UPDATE public.discord_birthday_posts SET day = pg_temp.today() - 1, claimed_at = now() - interval '1 hour', first_tried_at = now() - interval '1 hour',
  posts = 5, next_try_at = NULL WHERE guild_id = '959000000000000001';
SELECT results_eq('SELECT pg_temp.claimed()', ARRAY['1 birthdays'], 'a new day starts over');
SELECT results_eq($$SELECT posts, first_tried_at FROM public.discord_birthday_posts WHERE guild_id = '959000000000000001'$$, $$VALUES (0::smallint, now())$$,
  'with nothing left of the day before');

-- Years in the server need no birthday.
UPDATE public.discord_server_settings SET birthday_server_years = true WHERE guild_id = '959000000000000002';
SELECT results_eq('SELECT pg_temp.claimed()', ARRAY['2 server_birthdays'], 'server birthdays are a post of their own');
UPDATE public.discord_birthday_posts SET claimed_at = NULL, next_try_at = NULL, posts = 1 WHERE kind = 'server_birthdays';
SELECT is_empty('SELECT pg_temp.claimed()', 'once a day');

-- Gone with its person -----------------------------------------------------------------------------

DELETE FROM public.discord_birthdays;
SELECT pg_temp.fill_in(server, person, pg_temp.today()) FROM generate_series(1, 2) server, unnest(ARRAY['20', '21', '22']) person;
SELECT public.delete_discord_member_activity('959000000000000001', '20', true);
SELECT public.forget_departed_discord_members('959000000000000001', ARRAY['20', '21']);
SELECT results_eq('SELECT right(guild_id, 1) || discord_user_id FROM public.discord_birthdays ORDER BY 1', ARRAY['121', '220', '221', '222'],
  'with /privacy delete and when somebody left, in that server only');

SELECT * FROM finish();
ROLLBACK;
