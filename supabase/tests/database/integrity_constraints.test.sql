-- SW-535 (20261208170000): rules that used to be a read before a write.
-- One session can't race itself, so each test makes the second write that a
-- race would make and checks the database refuses it.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(25);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('53500000-0000-4000-8000-0000000000a1', 'sw535-a@test.local', '{"provider":"email"}', '{}'),
  ('53500000-0000-4000-8000-0000000000b1', 'sw535-b@test.local', '{"provider":"email"}', '{}');

-- commands -------------------------------------------------------------------
INSERT INTO public.integrations (user_id) VALUES ('53500000-0000-4000-8000-0000000000a1') ON CONFLICT DO NOTHING;
INSERT INTO public.integrations_twitch (user_id, twitch_username, twitch_user_id)
VALUES ('53500000-0000-4000-8000-0000000000a1', 'sw535a', 'sw535-channel');
INSERT INTO public.default_chat_commands (id, command, message)
VALUES ('53500000-0000-4000-8000-0000000000c1', '!sw535', 'hi');
INSERT INTO public.commands (channel_id, default_command_id, enabled)
VALUES ('sw535-channel', '53500000-0000-4000-8000-0000000000c1', true);

SELECT throws_ok($$INSERT INTO public.commands (channel_id, default_command_id) VALUES ('sw535-channel', '53500000-0000-4000-8000-0000000000c1')$$,
  '23505', NULL, 'a default command has one row per channel');
SELECT lives_ok($$INSERT INTO public.commands (channel_id, default_command_id, enabled) VALUES ('sw535-channel', '53500000-0000-4000-8000-0000000000c1', false)
  ON CONFLICT (channel_id, default_command_id) DO UPDATE SET enabled = excluded.enabled$$,
  'the toggle upsert updates the existing row');
SELECT results_eq($$SELECT enabled FROM public.commands WHERE channel_id = 'sw535-channel' AND default_command_id = '53500000-0000-4000-8000-0000000000c1'$$, ARRAY[false], 'toggle turned it off');

-- user_roles -----------------------------------------------------------------
INSERT INTO public.user_roles (user_id, role) VALUES ('53500000-0000-4000-8000-0000000000a1', 'admin');
SELECT throws_ok($$INSERT INTO public.user_roles (user_id, role) VALUES ('53500000-0000-4000-8000-0000000000a1', 'admin')$$,
  '23505', NULL, 'a role is held once');

-- discord_live_posts -----------------------------------------------------------
SELECT lives_ok($$INSERT INTO public.discord_live_posts (broadcaster_id, stream_id, channel_id, user_login, user_name, started_at)
  VALUES ('sw535-b', 's1', 'c', 'l', 'n', now())$$, 'a claim has no message id yet');
SELECT throws_ok($$INSERT INTO public.discord_live_posts (broadcaster_id, stream_id, channel_id, user_login, user_name, started_at)
  VALUES ('sw535-b', 's1', 'c', 'l', 'n', now())$$, '23505', NULL, 'a second claim for the same stream is refused');

-- clip folders -----------------------------------------------------------------
INSERT INTO public.clips (twitch_clip_id, title, creator_name, url, broadcaster_name, created_at_twitch, broadcaster_id, creator_id)
VALUES ('sw535-clip', 't', 'c', 'https://clips.twitch.tv/x', 'b', now(), 'sw535-channel', 'c');
INSERT INTO public.clip_folders (id, user_id, name, href, parent_folder_id) VALUES
  ('53500000-0000-4000-8000-0000000000f1', '53500000-0000-4000-8000-0000000000a1', 'a b', 'a%20b', NULL),
  ('53500000-0000-4000-8000-0000000000f2', '53500000-0000-4000-8000-0000000000a1', 'kid', 'a%20b/kid', '53500000-0000-4000-8000-0000000000f1'),
  ('53500000-0000-4000-8000-0000000000f3', '53500000-0000-4000-8000-0000000000a1', 'a bc', 'a%20bc', NULL),
  ('53500000-0000-4000-8000-0000000000f4', '53500000-0000-4000-8000-0000000000a1', 'kid', 'a%20bc/kid', '53500000-0000-4000-8000-0000000000f3');

SELECT throws_ok($$INSERT INTO public.clip_folder_junction (clip_id, user_id, folder_id) VALUES ('sw535-clip', '53500000-0000-4000-8000-0000000000a1', NULL)$$,
  '23502', NULL, 'a junction row needs a folder');
SELECT throws_ok($$INSERT INTO public.clip_folder_junction (clip_id, user_id, folder_id) VALUES ('no-such-clip', '53500000-0000-4000-8000-0000000000a1', '53500000-0000-4000-8000-0000000000f1')$$,
  '23503', NULL, 'a junction row needs a real clip');
SELECT throws_ok($$INSERT INTO public.clip_folders (user_id, name, href, parent_folder_id) VALUES ('53500000-0000-4000-8000-0000000000a1', 'other', 'a%20b', '53500000-0000-4000-8000-0000000000f3')$$,
  '23505', NULL, 'two folders of one user cannot share an href');

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"53500000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';
SELECT lives_ok($$SELECT public.rename_clip_folder('53500000-0000-4000-8000-0000000000f1', '53500000-0000-4000-8000-0000000000a1', 'z', 'z')$$,
  'the owner renames a folder');
SELECT results_eq($$SELECT href FROM public.clip_folders WHERE user_id = '53500000-0000-4000-8000-0000000000a1' ORDER BY href$$,
  ARRAY['a%20bc', 'a%20bc/kid', 'z', 'z/kid'], 'the child moved with it; the look-alike prefix did not');
SELECT lives_ok($$SELECT public.rename_clip_folder('53500000-0000-4000-8000-0000000000f2', '53500000-0000-4000-8000-0000000000a1', 'kid2', 'kid2')$$,
  'a child is renamed with only its own segment');
SELECT results_eq($$SELECT href FROM public.clip_folders WHERE id = '53500000-0000-4000-8000-0000000000f2'$$,
  ARRAY['z/kid2'], 'the parent path comes from the database');
SET LOCAL "request.jwt.claims" TO '{"sub":"53500000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT throws_ok($$SELECT public.rename_clip_folder('53500000-0000-4000-8000-0000000000f1', '53500000-0000-4000-8000-0000000000a1', 'y', 'y')$$,
  'P0002', NULL, 'another user cannot rename it');
SELECT throws_ok($$SELECT public.create_ingest_key('53500000-0000-4000-8000-0000000000b1', 'x', 'sw535-k0', 'sw535-o0')$$,
  '42501', NULL, 'users cannot call create_ingest_key');
RESET ROLE;

-- ingest keys ----------------------------------------------------------------
SET LOCAL ROLE service_role;
SELECT lives_ok($$SELECT public.create_ingest_key('53500000-0000-4000-8000-0000000000b1', 'Camera 1', 'sw535-k1', 'sw535-o1')$$,
  'the first key is created');
SELECT results_eq($$SELECT count(*)::int FROM public.ingest_output_keys o JOIN public.ingest_stream_keys k ON k.id = o.key_id WHERE k.stream_key = 'sw535-k1'$$,
  ARRAY[1], 'with its output key');
SELECT throws_ok($$SELECT public.create_ingest_key('53500000-0000-4000-8000-0000000000b1', 'Camera 2', 'sw535-k2', 'sw535-o2')$$,
  'P0001', 'stream_key_limit', 'without a plan that allows more, one key');
RESET ROLE;
INSERT INTO public.user_subscriptions (user_id, plan_id, status) VALUES ('53500000-0000-4000-8000-0000000000b1', 'ingest_server_pro', 'active');
SET LOCAL ROLE service_role;
SELECT lives_ok($$SELECT public.create_ingest_key('53500000-0000-4000-8000-0000000000b1', 'Camera 2', 'sw535-k2', 'sw535-o2')$$,
  'a plan with max_stream_keys 2 allows a second');
SELECT throws_ok($$SELECT public.create_ingest_key('53500000-0000-4000-8000-0000000000b1', 'Camera 3', 'sw535-k3', 'sw535-o3')$$,
  'P0001', 'stream_key_limit', 'but not a third');
RESET ROLE;

-- subscriptions --------------------------------------------------------------
SELECT throws_ok($$INSERT INTO public.user_subscriptions (user_id, plan_id, status) VALUES ('53500000-0000-4000-8000-0000000000b1', 'ingest_server_basic', 'trialing')$$,
  '23505', NULL, 'a second live plan for the same product is refused');
SELECT lives_ok($$INSERT INTO public.user_subscriptions (user_id, plan_id, status) VALUES ('53500000-0000-4000-8000-0000000000b1', 'cloud_obs_720p_30', 'active')$$,
  'a plan for another product is fine');
SELECT lives_ok($$UPDATE public.user_subscriptions SET status = 'canceled' WHERE user_id = '53500000-0000-4000-8000-0000000000b1' AND plan_id = 'ingest_server_pro';
  INSERT INTO public.user_subscriptions (user_id, plan_id, status) VALUES ('53500000-0000-4000-8000-0000000000b1', 'ingest_server_basic', 'active')$$,
  'cancel first, then the new plan goes in');

-- obs_instances ----------------------------------------------------------------
INSERT INTO public.obs_nodes (id, name, max_instances) VALUES ('53500000-0000-4000-8000-0000000000d1', 'sw535-node', 1);
INSERT INTO public.obs_instances (user_id, node_id, container_name, resolution, vram_allocated_mb, memory_mb, cpu_quota, shm_size, subscription_id)
SELECT '53500000-0000-4000-8000-0000000000b1', '53500000-0000-4000-8000-0000000000d1', 'sw535-1', '720p', 512, 2048, 1, '1g', id
FROM public.user_subscriptions WHERE user_id = '53500000-0000-4000-8000-0000000000b1' AND plan_id = 'cloud_obs_720p_30';

SELECT throws_ok($$INSERT INTO public.obs_instances (user_id, node_id, container_name, resolution, vram_allocated_mb, memory_mb, cpu_quota, shm_size)
  VALUES ('53500000-0000-4000-8000-0000000000a1', '53500000-0000-4000-8000-0000000000d1', 'sw535-2', '720p', 512, 2048, 1, '1g')$$,
  'P0001', 'obs node is full', 'a full node takes no new instance');
UPDATE public.obs_nodes SET max_instances = 5 WHERE id = '53500000-0000-4000-8000-0000000000d1';
SELECT throws_ok($$INSERT INTO public.obs_instances (user_id, node_id, container_name, resolution, vram_allocated_mb, memory_mb, cpu_quota, shm_size, subscription_id)
  SELECT '53500000-0000-4000-8000-0000000000b1', '53500000-0000-4000-8000-0000000000d1', 'sw535-3', '720p', 512, 2048, 1, '1g', id
  FROM public.user_subscriptions WHERE user_id = '53500000-0000-4000-8000-0000000000b1' AND plan_id = 'cloud_obs_720p_30'$$,
  'P0001', 'plan instance limit reached', 'the plan''s max_instances caps the user');

SELECT * FROM finish();
ROLLBACK;
