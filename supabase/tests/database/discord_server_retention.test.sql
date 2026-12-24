-- How long the data of streamers' Discord servers stays (20270227103300).
-- Each table gets a row past its period, one just inside it, and where it
-- matters one that stays whatever its age.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(13);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5d700000-0000-4000-8000-0000000000a1', 'discord-retention@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.workflows (id, user_id, name)
  VALUES ('5d700000-0000-4000-8000-0000000000f1', '5d700000-0000-4000-8000-0000000000a1', 'Discord retention test');
SELECT public.link_discord_server('957000000000000001', '5d700000-0000-4000-8000-0000000000a1', 'Server', '9599') \gset ignored_

INSERT INTO public.discord_alert_posts (guild_id, broadcaster_id, stream_id, channel_id, on_end, started_at, created_at)
  SELECT '957000000000000001', '1', v, '1', 'keep', now(), now() - v::interval FROM unnest(ARRAY['92 days', '91 days', '89 days']) v;
INSERT INTO public.discord_clip_rules (id, guild_id, channel_id) VALUES ('5d700000-0000-4000-8000-0000000000c1', '957000000000000001', '1');
INSERT INTO public.discord_clip_posts (rule_id, guild_id, twitch_clip_id, channel_id, created_at)
  SELECT '5d700000-0000-4000-8000-0000000000c1', '957000000000000001', v, '1', now() - v::interval FROM unnest(ARRAY['91 days', '89 days']) v;
INSERT INTO public.discord_recap_posts (guild_id, stream_id, stream_ids, due_at, created_at)
  SELECT '957000000000000001', v, ARRAY[v], now(), now() - v::interval FROM unnest(ARRAY['91 days', '89 days']) v;
INSERT INTO public.discord_workflow_messages (guild_id, channel_id, message_id, workflow_id, user_id, created_at)
  SELECT '957000000000000001', '1', split_part(v, ' ', 1), '5d700000-0000-4000-8000-0000000000f1', '5d700000-0000-4000-8000-0000000000a1',
    now() - v::interval FROM unnest(ARRAY['91 days', '89 days']) v;
INSERT INTO public.discord_schedule_events (guild_id, twitch_segment_id, starts_at)
  SELECT '957000000000000001', v, now() - v::interval FROM unnest(ARRAY['31 days', '29 days', '-7 days']) v;
INSERT INTO public.discord_role_marks (guild_id, discord_user_id, role_id, changed_at)
  SELECT '957000000000000001', split_part(v, ' ', 1), '1', now() - v::interval FROM unnest(ARRAY['25 hours', '23 hours']) v;
INSERT INTO public.discord_role_grants (guild_id, discord_user_id, role_id, source, source_key, state, already_had, give_before, changed_at) VALUES
  ('957000000000000001', '1', '1', 'reward', 'a waited too long', 'waiting', NULL, now() - interval '1 minute', now()),
  ('957000000000000001', '1', '1', 'reward', 'b still waits', 'waiting', NULL, now() + interval '1 minute', now() - interval '1 year'),
  ('957000000000000001', '1', '1', 'reward', 'd done 8 days ago', 'done', false, now() - interval '1 year', now() - interval '8 days'),
  ('957000000000000001', '1', '1', 'reward', 'e done 6 days ago', 'done', false, NULL, now() - interval '6 days'),
  ('957000000000000001', '1', '1', 'reward', 'f has it for good', 'active', false, now() - interval '1 year', now() - interval '1 year'),
  ('957000000000000001', '1', '1', 'reward', 'g still has to come off', 'take', false, NULL, now() - interval '1 year');
INSERT INTO public.discord_role_grants (guild_id, discord_user_id, role_id, source, source_key, state, expires_at, changed_at)
  VALUES ('957000000000000001', '1', '1', 'workflow', 'c waits until its end', 'waiting', now() + interval '1 minute', now() - interval '1 year');
INSERT INTO public.discord_invite_links (guild_id, code, gone_at) VALUES
  ('957000000000000001', 'a gone, brought nobody', now() - interval '25 hours'),
  ('957000000000000001', 'b gone, brought somebody', now() - interval '1 year'),
  ('957000000000000001', 'c works, brought nobody', NULL),
  ('957000000000000001', 'd only just gone', now() - interval '23 hours'),
  ('957000000000000001', 'e gone, brought a crowd', now() - interval '1 year');
INSERT INTO public.discord_invite_crowds (guild_id, code, crowd_at, people)
  VALUES ('957000000000000001', 'e gone, brought a crowd', now() - interval '1 year', 4);
INSERT INTO public.discord_invite_joins (guild_id, code, joined_at, left_at)
  VALUES ('957000000000000001', 'b gone, brought somebody', now() - interval '1 year', now());

SELECT lives_ok('SELECT public.purge_data_past_retention(1)', 'the purge runs');
SELECT set_eq($$SELECT stream_id FROM public.discord_alert_posts WHERE guild_id = '957000000000000001'$$,
  ARRAY['91 days', '89 days'], 'at most so many rows of a kind at a time, the oldest first');
SELECT public.purge_data_past_retention() \gset ignored_

SELECT set_eq($$SELECT stream_id FROM public.discord_alert_posts WHERE guild_id = '957000000000000001'$$, ARRAY['89 days'], 'alerts: 90 days');
SELECT set_eq($$SELECT twitch_clip_id FROM public.discord_clip_posts WHERE guild_id = '957000000000000001'$$, ARRAY['89 days'], 'clip posts: 90 days');
SELECT set_eq($$SELECT stream_id FROM public.discord_recap_posts WHERE guild_id = '957000000000000001'$$, ARRAY['89 days'], 'recaps: 90 days');
SELECT set_eq($$SELECT message_id FROM public.discord_workflow_messages WHERE guild_id = '957000000000000001'$$, ARRAY['89'], 'workflow messages: 90 days');
SELECT set_eq($$SELECT twitch_segment_id FROM public.discord_schedule_events WHERE guild_id = '957000000000000001'$$,
  ARRAY['29 days', '-7 days'], 'schedule events: 30 days after they started');
SELECT set_eq($$SELECT discord_user_id FROM public.discord_role_marks WHERE guild_id = '957000000000000001'$$, ARRAY['23'], 'role marks: a day');
SELECT set_eq($$SELECT source_key FROM public.discord_role_grants WHERE guild_id = '957000000000000001'$$,
  ARRAY['b still waits', 'c waits until its end', 'e done 6 days ago', 'f has it for good', 'g still has to come off'],
  'roles: what is over goes, and a role somebody has never does');
SELECT set_eq($$SELECT code FROM public.discord_invite_links WHERE guild_id = '957000000000000001'$$,
  ARRAY['b gone, brought somebody', 'c works, brought nobody', 'd only just gone', 'e gone, brought a crowd'], 'invite links: gone for a day and never brought anybody in');

SELECT throws_ok($$UPDATE public.discord_role_grants SET expires_at = NULL WHERE source_key = 'c waits until its end'$$, '23514', NULL,
  'a role never waits for somebody without a last day');
SELECT is((SELECT count(*)::integer FROM public.discord_clip_rules WHERE guild_id = '957000000000000001'), 1, 'what somebody set up stays');
SELECT is(
  (SELECT sum(value::integer)::integer FROM jsonb_each_text(public.purge_data_past_retention()) WHERE key LIKE 'discord\_%'), 0,
  'and the next run finds nothing');

SELECT * FROM finish();
ROLLBACK;
