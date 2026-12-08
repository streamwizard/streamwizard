-- SW-538: each delete path either succeeds without leaving orphans or is
-- refused on purpose (20261208113000_delete_paths_fk_rules).
--   - an account without Twitch (Discord only) is wiped by delete_account_data,
--     including the Discord rows keyed by the snowflake, and its auth user can
--     then be deleted;
--   - a Twitch link, a VOD and a stream key delete with their child rows;
--   - removing a default command or a plan follows its chosen rule.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(38);

-- D is Discord only and gets deleted; E is another Discord user who stays;
-- T has Twitch and loses the Twitch link.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('53800000-0000-4000-8000-0000000000d1', 'sw538-d@test.local', '{"provider":"discord"}',
   '{"provider_id":"95380000000000001","full_name":"sw538_d"}'),
  ('53800000-0000-4000-8000-0000000000e1', 'sw538-e@test.local', '{"provider":"discord"}',
   '{"provider_id":"95380000000000002","full_name":"sw538_e"}'),
  ('53800000-0000-4000-8000-0000000000f1', 'sw538-t@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9538001001","nickname":"sw538_t"}');
INSERT INTO public.users (id, email, name) VALUES
  ('53800000-0000-4000-8000-0000000000d1', 'sw538-d@test.local', 'sw538_d'),
  ('53800000-0000-4000-8000-0000000000e1', 'sw538-e@test.local', 'sw538_e')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.integrations (user_id) VALUES
  ('53800000-0000-4000-8000-0000000000d1'), ('53800000-0000-4000-8000-0000000000e1')
ON CONFLICT DO NOTHING;
INSERT INTO public.integrations_discord (user_id, discord_user_id, discord_username) VALUES
  ('53800000-0000-4000-8000-0000000000d1', '95380000000000001', 'sw538_d'),
  ('53800000-0000-4000-8000-0000000000e1', '95380000000000002', 'sw538_e')
ON CONFLICT DO NOTHING;

-- D's own rows (these blocked the auth delete before: NO ACTION foreign keys).
INSERT INTO public.clip_folders (id, user_id, name, href, parent_folder_id) VALUES
  ('53800000-0000-4000-8000-0000000000d2', '53800000-0000-4000-8000-0000000000d1', 'top', 'top', NULL);
INSERT INTO public.clip_folders (id, user_id, name, href, parent_folder_id) VALUES
  ('53800000-0000-4000-8000-0000000000d3', '53800000-0000-4000-8000-0000000000d1', 'child', 'child', '53800000-0000-4000-8000-0000000000d2');
INSERT INTO public.overlay_widgets (id, user_id, name) VALUES
  ('53800000-0000-4000-8000-0000000000d4', '53800000-0000-4000-8000-0000000000d1', 'w');
INSERT INTO public.overlay_widget_library_entries (widget_id, user_id, title) VALUES
  ('53800000-0000-4000-8000-0000000000d4', '53800000-0000-4000-8000-0000000000d1', 'w');

-- Discord rows keyed by the snowflake, for D and for E.
INSERT INTO public.discord_voice_hubs (id, guild_id, lobby_channel_id) VALUES
  ('53800000-0000-4000-8000-0000000000a1', 'sw538-guild', 'sw538-lobby');
INSERT INTO public.discord_daily_activity (guild_id, user_id, activity_date) VALUES
  ('sw538-guild', '95380000000000001', current_date), ('sw538-guild', '95380000000000002', current_date);
INSERT INTO public.discord_guild_members (guild_id, user_id, join_number) VALUES
  ('sw538-guild', '95380000000000001', 1), ('sw538-guild', '95380000000000002', 2);
INSERT INTO public.discord_voice_sessions (guild_id, user_id, channel_id) VALUES
  ('sw538-guild', '95380000000000001', 'c1'), ('sw538-guild', '95380000000000002', 'c2');
INSERT INTO public.discord_voice_owner_prefs (hub_id, guild_id, discord_user_id, banned_user_ids) VALUES
  ('53800000-0000-4000-8000-0000000000a1', 'sw538-guild', '95380000000000001', '{}'),
  ('53800000-0000-4000-8000-0000000000a1', 'sw538-guild', '95380000000000002', '{95380000000000001,95380000000000003}');
INSERT INTO public.discord_voice_channels (channel_id, guild_id, owner_discord_user_id, banned_user_ids) VALUES
  ('sw538-vc-d', 'sw538-guild', '95380000000000001', '{}'),
  ('sw538-vc-old', 'sw538-guild', 'deleted:sw538-vc-old', '{}'),
  ('sw538-vc-e', 'sw538-guild', '95380000000000002', '{95380000000000001}');
INSERT INTO public.discord_voice_rename_blocks (guild_id, discord_user_id, username, blocked_by_discord_user_id, blocked_by_username) VALUES
  ('sw538-guild', '95380000000000001', 'sw538_d', '95380000000000002', 'sw538_e'),
  ('sw538-guild', '95380000000000002', 'sw538_e', '95380000000000001', 'sw538_d');
INSERT INTO public.discord_live_roles (discord_user_id, broadcaster_id, role_id) VALUES
  ('95380000000000001', 'sw538-b', 'r'), ('95380000000000002', 'sw538-b', 'r');

-- Grants -------------------------------------------------------------------------
SELECT ok(NOT has_function_privilege('anon', 'public.delete_account_data(uuid, text, uuid)', 'EXECUTE'), 'anon cannot wipe accounts');
SELECT ok(NOT has_function_privilege('authenticated', 'public.delete_account_data(uuid, text, uuid)', 'EXECUTE'), 'authenticated cannot wipe accounts');
SELECT ok(has_function_privilege('service_role', 'public.delete_account_data(uuid, text, uuid)', 'EXECUTE'), 'the service role wipes accounts');

-- Discord-only account ---------------------------------------------------------------
SET LOCAL ROLE service_role;
SELECT is(public.delete_account_data('53800000-0000-4000-8000-000000000999'), NULL, 'an unknown user id deletes nothing');
SELECT is(public.delete_account_data('53800000-0000-4000-8000-0000000000d1', 'admin', '53800000-0000-4000-8000-0000000000e1'),
  '53800000-0000-4000-8000-0000000000d1'::uuid, 'an account without Twitch is wiped');
RESET ROLE;

SELECT lives_ok($$DELETE FROM auth.users WHERE id = '53800000-0000-4000-8000-0000000000d1'$$, 'its auth user can then be deleted');
SELECT is_empty($$SELECT 1 FROM public.clip_folders WHERE user_id = '53800000-0000-4000-8000-0000000000d1'$$, 'clip folders are gone');
SELECT is_empty($$SELECT 1 FROM public.overlay_widgets WHERE user_id = '53800000-0000-4000-8000-0000000000d1'$$, 'widgets are gone');
SELECT is_empty($$SELECT 1 FROM public.integrations_discord WHERE user_id = '53800000-0000-4000-8000-0000000000d1'$$, 'the Discord link is gone');
SELECT is_empty($$SELECT 1 FROM public.discord_daily_activity WHERE user_id = '95380000000000001'$$, 'daily activity is gone');
SELECT is_empty($$SELECT 1 FROM public.discord_guild_members WHERE user_id = '95380000000000001'$$, 'guild membership is gone');
SELECT is_empty($$SELECT 1 FROM public.discord_voice_sessions WHERE user_id = '95380000000000001'$$, 'voice sessions are gone');
SELECT is_empty($$SELECT 1 FROM public.discord_voice_owner_prefs WHERE discord_user_id = '95380000000000001'$$, 'voice prefs are gone');
SELECT is((SELECT owner_discord_user_id FROM public.discord_voice_channels WHERE channel_id = 'sw538-vc-d'), 'deleted:sw538-vc-d',
  'a temp channel they own stays tracked, owner anonymised next to an earlier deleted owner');
SELECT isnt_empty($$SELECT 1 FROM public.discord_live_roles WHERE discord_user_id = '95380000000000001'$$,
  'the live-role ledger stays so the sweeper can take the role back');
SELECT isnt_empty($$SELECT 1 FROM public.discord_voice_rename_blocks WHERE discord_user_id = '95380000000000001'$$,
  'a rename block placed on them stays');
SELECT isnt_empty($$SELECT 1 FROM public.platform_events WHERE event_type = 'user.deleted'
  AND subject_user_id = '53800000-0000-4000-8000-0000000000d1'$$, 'user.deleted is logged for an account without Twitch');
SELECT results_eq($$SELECT blocked_by_discord_user_id, blocked_by_username FROM public.discord_voice_rename_blocks WHERE discord_user_id = '95380000000000002'$$,
  $$VALUES ('deleted'::text, 'Deleted user'::text)$$, 'a rename block they set stays, without their name');
SELECT is((SELECT banned_user_ids FROM public.discord_voice_owner_prefs WHERE discord_user_id = '95380000000000002'),
  '{95380000000000001,95380000000000003}'::text[], 'bans on them in other owners'' prefs stay');
SELECT is((SELECT banned_user_ids FROM public.discord_voice_channels WHERE channel_id = 'sw538-vc-e'),
  '{95380000000000001}'::text[], 'bans on them in other channels stay');
SELECT results_eq(
  $$SELECT (SELECT count(*) FROM public.discord_daily_activity WHERE user_id = '95380000000000002')::int
         + (SELECT count(*) FROM public.discord_guild_members WHERE user_id = '95380000000000002')::int
         + (SELECT count(*) FROM public.discord_voice_sessions WHERE user_id = '95380000000000002')::int
         + (SELECT count(*) FROM public.discord_live_roles WHERE discord_user_id = '95380000000000002')::int$$,
  ARRAY[4], 'the other Discord user keeps their rows');

-- Auth delete without the RPC ---------------------------------------------------------
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('53800000-0000-4000-8000-0000000000a9', 'sw538-g@test.local', '{"provider":"discord"}',
   '{"provider_id":"95380000000000009","full_name":"sw538_g"}');
INSERT INTO public.clip_folders (id, user_id, name, href, parent_folder_id) VALUES
  ('53800000-0000-4000-8000-0000000000a7', '53800000-0000-4000-8000-0000000000a9', 'top', 'g-top', NULL);
INSERT INTO public.clip_folders (id, user_id, name, href, parent_folder_id) VALUES
  ('53800000-0000-4000-8000-0000000000a8', '53800000-0000-4000-8000-0000000000a9', 'child', 'g-child', '53800000-0000-4000-8000-0000000000a7'),
  ('53800000-0000-4000-8000-0000000000a5', '53800000-0000-4000-8000-0000000000a9', 'kept', 'g-kept', NULL);
INSERT INTO public.overlay_widgets (id, user_id, name) VALUES
  ('53800000-0000-4000-8000-0000000000a6', '53800000-0000-4000-8000-0000000000a9', 'w');
INSERT INTO public.overlay_widget_library_entries (widget_id, user_id, title) VALUES
  ('53800000-0000-4000-8000-0000000000a6', '53800000-0000-4000-8000-0000000000a9', 'w');
SELECT lives_ok($$DELETE FROM public.clip_folders WHERE id = '53800000-0000-4000-8000-0000000000a7'$$, 'a parent folder can be deleted');
SELECT is_empty($$SELECT 1 FROM public.clip_folders WHERE id = '53800000-0000-4000-8000-0000000000a8'$$, 'its subfolder goes with it');
INSERT INTO public.overlay_scenes (id, user_id, name, slug) VALUES
  ('53800000-0000-4000-8000-0000000000a4', '53800000-0000-4000-8000-0000000000a9', 'g', 'sw538-g-gggggggggggggggg');
INSERT INTO public.overlay_items (id, scene_id) VALUES
  ('53800000-0000-4000-8000-0000000000a3', '53800000-0000-4000-8000-0000000000a4');
INSERT INTO public.overlay_widget_instances (overlay_item_id, widget_id, user_id) VALUES
  ('53800000-0000-4000-8000-0000000000a3', '53800000-0000-4000-8000-0000000000a6', '53800000-0000-4000-8000-0000000000a9');
SELECT lives_ok($$DELETE FROM auth.users WHERE id = '53800000-0000-4000-8000-0000000000a9'$$, 'an auth user with folders and widgets can be deleted directly');
SELECT is_empty($$SELECT 1 FROM public.clip_folders WHERE user_id = '53800000-0000-4000-8000-0000000000a9'
  UNION ALL SELECT 1 FROM public.overlay_widget_instances WHERE user_id = '53800000-0000-4000-8000-0000000000a9'$$, 'their folders and widget instances go with it');
SELECT is_empty($$SELECT 1 FROM public.overlay_widgets WHERE user_id = '53800000-0000-4000-8000-0000000000a9'
  UNION ALL SELECT 1 FROM public.overlay_widget_library_entries WHERE user_id = '53800000-0000-4000-8000-0000000000a9'$$, 'their widgets go with it');

-- Twitch link with a VOD ---------------------------------------------------------------
INSERT INTO public.vods (broadcaster_id, stream_id, video_id) VALUES
  ('9538001001', 'sw538-stream-1', 'sw538-video-1'), ('9538001001', 'sw538-stream-2', 'sw538-video-2');
INSERT INTO public.stream_events (event_type, provider, broadcaster_id, stream_id) VALUES
  ('x', 'twitch', '9538001001', 'sw538-stream-1'), ('x', 'twitch', '9538001001', 'sw538-stream-2');
INSERT INTO public.stream_viewer_counts (stream_id, broadcaster_id, viewer_count, offset_seconds) VALUES
  ('sw538-stream-1', '9538001001', 1, 0);
INSERT INTO public.clips (twitch_clip_id, title, creator_name, url, broadcaster_name, created_at_twitch, user_id, broadcaster_id, creator_id, video_id) VALUES
  ('sw538-clip', 'c', 't', 'https://clips.test/538', 't', now(), NULL, '9538001001', '9538001001', 'sw538-video-1');

SELECT lives_ok($$DELETE FROM public.vods WHERE stream_id = 'sw538-stream-1'$$, 'a VOD with events, viewer counts and a clip can be deleted');
SELECT is_empty($$SELECT 1 FROM public.stream_events WHERE stream_id = 'sw538-stream-1'
  UNION ALL SELECT 1 FROM public.stream_viewer_counts WHERE stream_id = 'sw538-stream-1'$$, 'its events and viewer counts go with it');
SELECT results_eq($$SELECT video_id FROM public.clips WHERE twitch_clip_id = 'sw538-clip'$$, ARRAY[NULL::text], 'the clip stays without its VOD');
SELECT lives_ok($$DELETE FROM public.integrations_twitch WHERE twitch_user_id = '9538001001'$$, 'a Twitch link with a VOD can be deleted');
SELECT is_empty($$SELECT 1 FROM public.vods WHERE broadcaster_id = '9538001001'
  UNION ALL SELECT 1 FROM public.stream_events WHERE broadcaster_id = '9538001001'$$, 'its VODs and events go with it');

-- Stream key ---------------------------------------------------------------------------
-- The app refuses while a stream uses the key (ingestKeyHasOpenSession); the
-- database cascades so an account delete can't be blocked by one.
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key) VALUES
  ('53800000-0000-4000-8000-0000000000b1', '53800000-0000-4000-8000-0000000000e1', 'sw538-key');
INSERT INTO public.ingest_sessions (user_id, key_id, protocol) VALUES
  ('53800000-0000-4000-8000-0000000000e1', '53800000-0000-4000-8000-0000000000b1', 'srt');
SELECT lives_ok($$DELETE FROM public.ingest_stream_keys WHERE id = '53800000-0000-4000-8000-0000000000b1'$$, 'a stream key can be deleted');
SELECT is_empty($$SELECT 1 FROM public.ingest_sessions WHERE key_id = '53800000-0000-4000-8000-0000000000b1'$$, 'its sessions go with it');

-- Catalog rows -------------------------------------------------------------------------
INSERT INTO public.default_chat_commands (id, command, message) VALUES
  ('53800000-0000-4000-8000-0000000000c1', 'sw538', 'hi');
INSERT INTO public.integrations_twitch (user_id, twitch_username, twitch_user_id) VALUES
  ('53800000-0000-4000-8000-0000000000e1', 'sw538_e', '9538001002');
-- A trigger may already have copied the default into the channel's commands.
INSERT INTO public.commands (channel_id, default_command_id) VALUES ('9538001002', '53800000-0000-4000-8000-0000000000c1')
ON CONFLICT DO NOTHING;
CREATE TEMP TABLE sw538_cmd AS SELECT id FROM public.commands WHERE default_command_id = '53800000-0000-4000-8000-0000000000c1';
SELECT lives_ok($$DELETE FROM public.default_chat_commands WHERE id = '53800000-0000-4000-8000-0000000000c1'$$, 'a default command can be removed');
SELECT results_eq($$SELECT c.default_command_id FROM public.commands c JOIN sw538_cmd t ON t.id = c.id$$,
  ARRAY[NULL::uuid], 'the channel command made from it stays, unlinked');

INSERT INTO public.products (id, name) VALUES ('sw538-product', 'p');
INSERT INTO public.plans (id, product_id, name) VALUES ('sw538-plan', 'sw538-product', 'p');
INSERT INTO public.user_subscriptions (user_id, plan_id) VALUES ('53800000-0000-4000-8000-0000000000e1', 'sw538-plan');
SELECT throws_ok($$DELETE FROM public.plans WHERE id = 'sw538-plan'$$, '23503', NULL, 'a plan with subscriptions cannot be deleted');
SELECT results_eq($$SELECT confdeltype::text FROM pg_constraint WHERE conname IN ('plans_product_id_fkey', 'user_subscriptions_plan_id_fkey')$$,
  $$VALUES ('r'), ('r')$$, 'both billing keys are RESTRICT on purpose');
SELECT throws_ok($$DELETE FROM public.products WHERE id = 'sw538-product'$$, '23503', NULL, 'a product with plans cannot be deleted');

SELECT * FROM finish();
ROLLBACK;
