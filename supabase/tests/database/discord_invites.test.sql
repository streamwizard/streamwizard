-- Which invite link brings people in (20270227101500): discord_invite_stats()
-- and what stays of somebody who left.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(9);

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
  ('youtube', 'dashboard', 3::bigint, 1::bigint),
  ('twitch', 'dashboard', 2, 2),
  (NULL, 'voice', 2, 1),
  (NULL, NULL, 1, 1),
  ('old', NULL, 1, 0)$$,
  'the link that brought most people first, voice links together, and the joins we could not tie to a link');
SELECT results_eq($$SELECT * FROM public.discord_invite_stats('956000000000000001', now() - interval '7 days')$$, $$VALUES
  ('twitch', 'dashboard', 2::bigint, 2::bigint),
  ('youtube', 'dashboard', 2, 1),
  (NULL, 'voice', 2, 1),
  (NULL, NULL, 1, 1)$$, 'since a date, that date included');
SELECT results_eq($$SELECT * FROM public.discord_invite_stats('956000000000000002')$$,
  $$VALUES ('youtube', 'discord', 1::bigint, 1::bigint)$$, 'another server has its own numbers');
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

RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
