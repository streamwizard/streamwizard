-- delete_user_data_by_user_id finds the account by its user id
-- (20270204100200), so an account without a Twitch link is cleared like one
-- with: its rows, its clip folders at every depth, the linked Discord member's
-- activity and the text of their tickets. A second run does nothing.
-- The same step clears what they wrote from the event log and the ticket
-- timeline, their Discord id from the settings audit, and their ingest keys.
-- The media library's rows and storage counter go too, what the bot posted in
-- their tickets is emptied and their form answers are deleted (20270224100000).
-- So do their OBS plugin instances and the sessions of the phone app and the
-- plugin (20270227100200).
-- Clip folders, overlay widgets, widget instances and library entries also go
-- with the sign-in account on their own (20270204100000).
-- delete_user_data(twitch id) itself is covered in account_deletion.test.sql.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(39);

-- D signed up with Discord and has no Twitch link. T is a Twitch account.
-- C has neither and is removed as a sign-in account only. K keeps everything.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('61300000-0000-4000-8000-0000000000d1', 'delbyid-d@test.local', '{"provider":"discord"}',
   '{"provider_id":"961300000000000d1","full_name":"delbyid_d"}'),
  ('61300000-0000-4000-8000-0000000000a1', 'delbyid-t@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9613001001","nickname":"delbyid_t"}'),
  ('61300000-0000-4000-8000-0000000000c1', 'delbyid-c@test.local', '{"provider":"email"}', '{}'),
  ('61300000-0000-4000-8000-0000000000e1', 'delbyid-k@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9613001002","nickname":"delbyid_k"}');

-- Clip folders three deep for D, T and C; one for K.
INSERT INTO public.clip_folders (id, user_id, name, href, parent_folder_id) VALUES
  ('61300000-0000-4000-8000-0000000000d2', '61300000-0000-4000-8000-0000000000d1', 'D top', 'd-top', NULL),
  ('61300000-0000-4000-8000-0000000000d3', '61300000-0000-4000-8000-0000000000d1', 'D sub', 'd-sub', '61300000-0000-4000-8000-0000000000d2'),
  ('61300000-0000-4000-8000-0000000000d4', '61300000-0000-4000-8000-0000000000d1', 'D sub sub', 'd-sub-sub', '61300000-0000-4000-8000-0000000000d3'),
  ('61300000-0000-4000-8000-0000000000a2', '61300000-0000-4000-8000-0000000000a1', 'T top', 't-top', NULL),
  ('61300000-0000-4000-8000-0000000000a3', '61300000-0000-4000-8000-0000000000a1', 'T sub', 't-sub', '61300000-0000-4000-8000-0000000000a2'),
  ('61300000-0000-4000-8000-0000000000a4', '61300000-0000-4000-8000-0000000000a1', 'T sub sub', 't-sub-sub', '61300000-0000-4000-8000-0000000000a3'),
  ('61300000-0000-4000-8000-0000000000c2', '61300000-0000-4000-8000-0000000000c1', 'C top', 'c-top', NULL),
  ('61300000-0000-4000-8000-0000000000c3', '61300000-0000-4000-8000-0000000000c1', 'C sub', 'c-sub', '61300000-0000-4000-8000-0000000000c2'),
  ('61300000-0000-4000-8000-0000000000c4', '61300000-0000-4000-8000-0000000000c1', 'C sub sub', 'c-sub-sub', '61300000-0000-4000-8000-0000000000c3'),
  ('61300000-0000-4000-8000-0000000000e2', '61300000-0000-4000-8000-0000000000e1', 'K folder', 'k', NULL);

-- T's channel: a stream with events and viewer counts, clips, a pending clip.
INSERT INTO public.vods (stream_id, video_id, broadcaster_id) VALUES
  ('delbyid-t-stream', 'delbyid-t-video', '9613001001'),
  ('delbyid-k-stream', 'delbyid-k-video', '9613001002');
INSERT INTO public.stream_events (event_type, provider, broadcaster_id, stream_id) VALUES
  ('channel.follow', 'twitch', '9613001001', 'delbyid-t-stream'),
  ('channel.follow', 'twitch', '9613001002', 'delbyid-k-stream');
INSERT INTO public.stream_viewer_counts (stream_id, broadcaster_id, viewer_count, offset_seconds) VALUES
  ('delbyid-t-stream', '9613001001', 5, 60);
INSERT INTO public.broadcaster_live_status (broadcaster_id, broadcaster_name) VALUES ('9613001001', 'delbyid_t');
INSERT INTO public.system_events (event_type, provider, broadcaster_id) VALUES ('test.event', 'system', '9613001001');
INSERT INTO public.pending_clips (clip_id, broadcaster_id) VALUES ('delbyid-t-pending', '9613001001');
INSERT INTO public.twitch_clip_syncs (user_id, last_sync, clip_count, sync_status) VALUES
  ('61300000-0000-4000-8000-0000000000a1', now(), 2, 'completed');
INSERT INTO public.clips (twitch_clip_id, title, creator_name, url, broadcaster_name, created_at_twitch, user_id, broadcaster_id, creator_id, video_id) VALUES
  ('delbyid-t-private', 'Private', 't', 'https://clips.test/p', 't', now(), '61300000-0000-4000-8000-0000000000a1', '9613001001', '9613001001', 'delbyid-t-video'),
  ('delbyid-t-shared', 'Shared', 't', 'https://clips.test/s', 't', now(), '61300000-0000-4000-8000-0000000000a1', '9613001001', '9613001001', 'delbyid-t-video');
-- Entries in folders at every depth; D and K each filed T's shared clip.
INSERT INTO public.clip_folder_junction (clip_id, user_id, folder_id) VALUES
  ('delbyid-t-private', '61300000-0000-4000-8000-0000000000a1', '61300000-0000-4000-8000-0000000000a4'),
  ('delbyid-t-shared', '61300000-0000-4000-8000-0000000000a1', '61300000-0000-4000-8000-0000000000a2'),
  ('delbyid-t-shared', '61300000-0000-4000-8000-0000000000d1', '61300000-0000-4000-8000-0000000000d4'),
  ('delbyid-t-shared', '61300000-0000-4000-8000-0000000000e1', '61300000-0000-4000-8000-0000000000e2');

-- Overlays: a scene with an item, a custom widget placed on it and listed in the library.
INSERT INTO public.overlay_scenes (id, user_id, name, slug) VALUES
  ('61300000-0000-4000-8000-0000000000d5', '61300000-0000-4000-8000-0000000000d1', 'D scene', 'delbyid-d-dddddddddddddddd'),
  ('61300000-0000-4000-8000-0000000000a5', '61300000-0000-4000-8000-0000000000a1', 'T scene', 'delbyid-t-tttttttttttttttt'),
  ('61300000-0000-4000-8000-0000000000c5', '61300000-0000-4000-8000-0000000000c1', 'C scene', 'delbyid-c-cccccccccccccccc'),
  ('61300000-0000-4000-8000-0000000000e5', '61300000-0000-4000-8000-0000000000e1', 'K scene', 'delbyid-k-kkkkkkkkkkkkkkkk');
INSERT INTO public.overlay_items (id, scene_id) VALUES
  ('61300000-0000-4000-8000-0000000000d6', '61300000-0000-4000-8000-0000000000d5'),
  ('61300000-0000-4000-8000-0000000000a6', '61300000-0000-4000-8000-0000000000a5'),
  ('61300000-0000-4000-8000-0000000000c6', '61300000-0000-4000-8000-0000000000c5'),
  ('61300000-0000-4000-8000-0000000000e6', '61300000-0000-4000-8000-0000000000e5');
INSERT INTO public.overlay_widgets (id, user_id, name) VALUES
  ('61300000-0000-4000-8000-0000000000d7', '61300000-0000-4000-8000-0000000000d1', 'D widget'),
  ('61300000-0000-4000-8000-0000000000a7', '61300000-0000-4000-8000-0000000000a1', 'T widget'),
  ('61300000-0000-4000-8000-0000000000c7', '61300000-0000-4000-8000-0000000000c1', 'C widget'),
  ('61300000-0000-4000-8000-0000000000e7', '61300000-0000-4000-8000-0000000000e1', 'K widget');
INSERT INTO public.overlay_widget_instances (overlay_item_id, widget_id, user_id) VALUES
  ('61300000-0000-4000-8000-0000000000d6', '61300000-0000-4000-8000-0000000000d7', '61300000-0000-4000-8000-0000000000d1'),
  ('61300000-0000-4000-8000-0000000000a6', '61300000-0000-4000-8000-0000000000a7', '61300000-0000-4000-8000-0000000000a1'),
  ('61300000-0000-4000-8000-0000000000c6', '61300000-0000-4000-8000-0000000000c7', '61300000-0000-4000-8000-0000000000c1'),
  ('61300000-0000-4000-8000-0000000000e6', '61300000-0000-4000-8000-0000000000e7', '61300000-0000-4000-8000-0000000000e1');
INSERT INTO public.overlay_widget_library_entries (widget_id, user_id, title) VALUES
  ('61300000-0000-4000-8000-0000000000d7', '61300000-0000-4000-8000-0000000000d1', 'D widget'),
  ('61300000-0000-4000-8000-0000000000a7', '61300000-0000-4000-8000-0000000000a1', 'T widget'),
  ('61300000-0000-4000-8000-0000000000c7', '61300000-0000-4000-8000-0000000000c1', 'C widget'),
  ('61300000-0000-4000-8000-0000000000e7', '61300000-0000-4000-8000-0000000000e1', 'K widget');

-- Rows every account can have.
INSERT INTO public.user_states (user_id, key, value) VALUES
  ('61300000-0000-4000-8000-0000000000d1', 'deaths', '1'),
  ('61300000-0000-4000-8000-0000000000a1', 'deaths', '2'),
  ('61300000-0000-4000-8000-0000000000e1', 'deaths', '3');
INSERT INTO public.user_state_definitions (user_id, key) VALUES
  ('61300000-0000-4000-8000-0000000000d1', 'deaths'),
  ('61300000-0000-4000-8000-0000000000a1', 'deaths');
INSERT INTO public.user_preferences (user_id) VALUES
  ('61300000-0000-4000-8000-0000000000d1'), ('61300000-0000-4000-8000-0000000000a1')
ON CONFLICT (user_id) DO NOTHING;
INSERT INTO public.user_roles (user_id, role) VALUES
  ('61300000-0000-4000-8000-0000000000d1', 'smp_admin'),
  ('61300000-0000-4000-8000-0000000000a1', 'smp_admin');
INSERT INTO public.irl_geo_track (user_id, session_id, latitude, longitude, recorded_at) VALUES
  ('61300000-0000-4000-8000-0000000000d1', '61300000-0000-4000-8000-0000000000d8', 52.1, 5.1, now()),
  ('61300000-0000-4000-8000-0000000000a1', '61300000-0000-4000-8000-0000000000a8', 52.2, 5.2, now());
INSERT INTO public.testimonials (user_id, content, username, href, profile_img) VALUES
  ('61300000-0000-4000-8000-0000000000d1', 'Nice', 'delbyid_d', 'https://example.test/d', 'https://example.test/d.png'),
  ('61300000-0000-4000-8000-0000000000a1', 'Nice', 'delbyid_t', 'https://example.test/t', 'https://example.test/t.png');
INSERT INTO public.feedback (user_id, category, priority, title, description)
SELECT u, (enum_range(NULL::public.feedback_category))[1], (enum_range(NULL::public.feedback_priority))[1],
       'delbyid feedback', 'delbyid feedback description'
FROM (VALUES ('61300000-0000-4000-8000-0000000000d1'::uuid), ('61300000-0000-4000-8000-0000000000a1'::uuid)) AS v(u);

-- Media library: a file each, and one of T's that was never finished.
INSERT INTO public.user_assets (user_id, key, file_name, mime_type, size_bytes, kind, status)
SELECT u, 'assets/' || u || '/' || s || '.png', s || '.png', 'image/png', 100, 'image', s
FROM (VALUES ('61300000-0000-4000-8000-0000000000d1'::uuid, 'ready'), ('61300000-0000-4000-8000-0000000000a1'::uuid, 'ready'),
             ('61300000-0000-4000-8000-0000000000a1'::uuid, 'pending'), ('61300000-0000-4000-8000-0000000000c1'::uuid, 'ready'),
             ('61300000-0000-4000-8000-0000000000e1'::uuid, 'ready')) AS v(u, s);

-- D's Discord account (...d1) with activity and a ticket; ...e9 is a member without an account.
INSERT INTO public.integrations_discord (user_id, discord_user_id, discord_username) VALUES
  ('61300000-0000-4000-8000-0000000000d1', '961300000000000d1', 'delbyid_d');
INSERT INTO public.discord_daily_activity (guild_id, user_id, activity_date, messages_sent) VALUES
  ('9613000000000000g1', '961300000000000d1', current_date, 3),
  ('9613000000000000g1', '961300000000000e9', current_date, 5);
INSERT INTO public.discord_voice_sessions (guild_id, user_id, channel_id) VALUES
  ('9613000000000000g1', '961300000000000d1', '9613000000000000c1'),
  ('9613000000000000g1', '961300000000000e9', '9613000000000000c1');
INSERT INTO public.discord_guild_members (guild_id, user_id, join_number) VALUES
  ('9613000000000000g1', '961300000000000d1', 1),
  ('9613000000000000g1', '961300000000000e9', 2);
INSERT INTO public.discord_ticket_categories (guild_id, slug, name) VALUES ('9613000000000000g1', 'delbyidgeneral', 'General');
INSERT INTO public.discord_tickets (id, guild_id, ticket_number, channel_id, opener_discord_user_id, opener_user_id,
    opener_name, subject, description, category) VALUES
  ('61300000-0000-4000-8000-0000000000d9', '9613000000000000g1', 961301, '9613000000000000c2', '961300000000000d1',
   '61300000-0000-4000-8000-0000000000d1', 'delbyid_d', 'My subject', 'My description', 'delbyidgeneral');
INSERT INTO public.discord_ticket_messages (ticket_id, message_id, author_discord_id, author_name, content, created_at) VALUES
  ('61300000-0000-4000-8000-0000000000d9', '9613000000000000m1', '961300000000000d1', 'delbyid_d', 'My message', now()),
  ('61300000-0000-4000-8000-0000000000d9', '9613000000000000m2', '961300000000000e9', 'delbyid_staff', 'Staff reply', now());

-- The timeline of D's ticket and of a ticket another member opened, the same
-- changes in the event log, and a settings change each. In both tickets the
-- bot posted the card and a reply that staff typed in the dashboard.
INSERT INTO public.discord_tickets (id, guild_id, ticket_number, channel_id, opener_discord_user_id, opener_name,
    subject, description, category) VALUES
  ('61300000-0000-4000-8000-0000000000e9', '9613000000000000g1', 961302, '9613000000000000c3', '961300000000000e9',
   'delbyid_member', 'Their subject', 'Their description', 'delbyidgeneral');
INSERT INTO public.discord_ticket_messages (ticket_id, message_id, author_discord_id, author_name, author_is_bot, content, embeds, attachments, created_at)
SELECT t.id, m.prefix || right(t.id::text, 2), '9613000000000000b1', 'delbyid_bot', true, m.content, m.embeds, m.attachments, now()
FROM public.discord_tickets t,
  (VALUES ('card-', '<@member>', '[{"author":{"name":"Ticket #0001"},"title":"What they asked","fields":[{"name":"Question","value":"Answer"}]}]'::jsonb,
           '[{"name":"form.png","r2_key":"discord-tickets/form.png"}]'::jsonb),
          ('reply-', '', '[{"author":{"name":"Staff (via dashboard)"},"description":"Staff answer"}]'::jsonb, '[]'::jsonb))
    AS m(prefix, content, embeds, attachments)
WHERE t.guild_id = '9613000000000000g1';
INSERT INTO public.discord_ticket_answers (ticket_id, label, value, position) VALUES
  ('61300000-0000-4000-8000-0000000000d9', 'Question', 'My answer', 0),
  ('61300000-0000-4000-8000-0000000000e9', 'Question', 'Their answer', 0);
INSERT INTO public.discord_ticket_events (ticket_id, type, actor_discord_id, actor_name, detail) VALUES
  ('61300000-0000-4000-8000-0000000000d9', 'feedback_submitted', NULL, NULL, '{"rating":4,"comment":"My comment"}'),
  ('61300000-0000-4000-8000-0000000000d9', 'renamed', '961300000000000e9', 'delbyid_staff', '{"from":"My subject","to":"My new subject"}'),
  ('61300000-0000-4000-8000-0000000000d9', 'priority_changed', '961300000000000e9', 'delbyid_staff', '{"from":"low","to":"high"}'),
  ('61300000-0000-4000-8000-0000000000e9', 'feedback_submitted', NULL, NULL, '{"rating":5,"comment":"Their comment"}');
INSERT INTO public.platform_events (event_type, subject_user_id, payload) VALUES
  ('ticket.updated', '61300000-0000-4000-8000-0000000000d1', '{"change":"renamed","from":"My subject","to":"My new subject"}'),
  ('ticket.updated', '61300000-0000-4000-8000-0000000000d1', '{"change":"priority_changed","from":"low","to":"high"}'),
  ('ticket.updated', '61300000-0000-4000-8000-0000000000e1', '{"change":"renamed","from":"K subject","to":"K new subject"}');
INSERT INTO public.discord_settings_audit (guild_id, section, changed_by, changed_by_discord_id) VALUES
  ('9613000000000000g1', 'welcome', '61300000-0000-4000-8000-0000000000d1', '961300000000000d1'),
  ('9613000000000000g1', 'welcome', NULL, '961300000000000e9');

-- Ingest: a stream key with a session and an output key each.
INSERT INTO public.ingest_stream_keys (id, user_id, stream_key_hash, stream_key_prefix) VALUES
  ('61300000-0000-4000-8000-0000000000da', '61300000-0000-4000-8000-0000000000d1', repeat('6d', 32), 'delbyidd'),
  ('61300000-0000-4000-8000-0000000000aa', '61300000-0000-4000-8000-0000000000a1', repeat('6a', 32), 'delbyidt'),
  ('61300000-0000-4000-8000-0000000000ea', '61300000-0000-4000-8000-0000000000e1', repeat('6e', 32), 'delbyidk');
INSERT INTO public.ingest_sessions (user_id, key_id, protocol) VALUES
  ('61300000-0000-4000-8000-0000000000d1', '61300000-0000-4000-8000-0000000000da', 'srt'),
  ('61300000-0000-4000-8000-0000000000a1', '61300000-0000-4000-8000-0000000000aa', 'srt'),
  ('61300000-0000-4000-8000-0000000000e1', '61300000-0000-4000-8000-0000000000ea', 'srt');
INSERT INTO public.ingest_output_keys (user_id, key_id, output_key) VALUES
  ('61300000-0000-4000-8000-0000000000d1', '61300000-0000-4000-8000-0000000000da', 'delbyid-output-d'),
  ('61300000-0000-4000-8000-0000000000a1', '61300000-0000-4000-8000-0000000000aa', 'delbyid-output-t'),
  ('61300000-0000-4000-8000-0000000000e1', '61300000-0000-4000-8000-0000000000ea', 'delbyid-output-k');
-- StreamWizard Live: a session on that key, and an OBS plugin with one.
INSERT INTO public.live_sessions (wire_id, user_id, key_id, secret_ciphertext, secret_iv, secret_tag, protocol_version) VALUES
  ('61300000000000d1', '61300000-0000-4000-8000-0000000000d1', '61300000-0000-4000-8000-0000000000da', 'ct', 'iv', 'tag', 1),
  ('61300000000000a1', '61300000-0000-4000-8000-0000000000a1', '61300000-0000-4000-8000-0000000000aa', 'ct', 'iv', 'tag', 1),
  ('61300000000000e1', '61300000-0000-4000-8000-0000000000e1', '61300000-0000-4000-8000-0000000000ea', 'ct', 'iv', 'tag', 1);
INSERT INTO public.obs_plugin_instances (id, user_id, kind, name, token_hash, last_ip) VALUES
  ('61300000-0000-4000-8000-0000000000db', '61300000-0000-4000-8000-0000000000d1', 'home', 'D computer', repeat('7d', 32), '10.0.0.9'),
  ('61300000-0000-4000-8000-0000000000ab', '61300000-0000-4000-8000-0000000000a1', 'home', 'T computer', repeat('7a', 32), '10.0.0.9'),
  ('61300000-0000-4000-8000-0000000000eb', '61300000-0000-4000-8000-0000000000e1', 'home', 'K computer', repeat('7e', 32), '10.0.0.9');
INSERT INTO public.plugin_sessions (wire_id, instance_id, user_id, secret_ciphertext, secret_iv, secret_tag, protocol_version) VALUES
  ('61300000000000d2', '61300000-0000-4000-8000-0000000000db', '61300000-0000-4000-8000-0000000000d1', 'ct', 'iv', 'tag', 1),
  ('61300000000000a2', '61300000-0000-4000-8000-0000000000ab', '61300000-0000-4000-8000-0000000000a1', 'ct', 'iv', 'tag', 1),
  ('61300000000000e2', '61300000-0000-4000-8000-0000000000eb', '61300000-0000-4000-8000-0000000000e1', 'ct', 'iv', 'tag', 1);

-- The tables delete_user_data_by_user_id clears, by account.
CREATE FUNCTION pg_temp.account_rows(p_user_id uuid) RETURNS SETOF text LANGUAGE sql AS $$
  SELECT 'users' WHERE EXISTS (SELECT 1 FROM public.users WHERE id = p_user_id)
  UNION ALL SELECT 'integrations' WHERE EXISTS (SELECT 1 FROM public.integrations WHERE user_id = p_user_id)
  UNION ALL SELECT 'integrations_twitch' WHERE EXISTS (SELECT 1 FROM public.integrations_twitch WHERE user_id = p_user_id)
  UNION ALL SELECT 'integrations_discord' WHERE EXISTS (SELECT 1 FROM public.integrations_discord WHERE user_id = p_user_id)
  UNION ALL SELECT 'user_roles' WHERE EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_user_id)
  UNION ALL SELECT 'user_preferences' WHERE EXISTS (SELECT 1 FROM public.user_preferences WHERE user_id = p_user_id)
  UNION ALL SELECT 'user_states' WHERE EXISTS (SELECT 1 FROM public.user_states WHERE user_id = p_user_id)
  UNION ALL SELECT 'user_state_definitions' WHERE EXISTS (SELECT 1 FROM public.user_state_definitions WHERE user_id = p_user_id)
  UNION ALL SELECT 'clip_folders' WHERE EXISTS (SELECT 1 FROM public.clip_folders WHERE user_id = p_user_id)
  UNION ALL SELECT 'clip_folder_junction' WHERE EXISTS (SELECT 1 FROM public.clip_folder_junction WHERE user_id = p_user_id)
  UNION ALL SELECT 'clips' WHERE EXISTS (SELECT 1 FROM public.clips WHERE user_id = p_user_id)
  UNION ALL SELECT 'twitch_clip_syncs' WHERE EXISTS (SELECT 1 FROM public.twitch_clip_syncs WHERE user_id = p_user_id)
  UNION ALL SELECT 'overlay_scenes' WHERE EXISTS (SELECT 1 FROM public.overlay_scenes WHERE user_id = p_user_id)
  UNION ALL SELECT 'overlay_widgets' WHERE EXISTS (SELECT 1 FROM public.overlay_widgets WHERE user_id = p_user_id)
  UNION ALL SELECT 'overlay_widget_instances' WHERE EXISTS (SELECT 1 FROM public.overlay_widget_instances WHERE user_id = p_user_id)
  UNION ALL SELECT 'overlay_widget_library_entries' WHERE EXISTS (SELECT 1 FROM public.overlay_widget_library_entries WHERE user_id = p_user_id)
  UNION ALL SELECT 'irl_geo_track' WHERE EXISTS (SELECT 1 FROM public.irl_geo_track WHERE user_id = p_user_id)
  UNION ALL SELECT 'testimonials' WHERE EXISTS (SELECT 1 FROM public.testimonials WHERE user_id = p_user_id)
  UNION ALL SELECT 'feedback' WHERE EXISTS (SELECT 1 FROM public.feedback WHERE user_id = p_user_id)
  UNION ALL SELECT 'ingest_stream_keys' WHERE EXISTS (SELECT 1 FROM public.ingest_stream_keys WHERE user_id = p_user_id)
  UNION ALL SELECT 'ingest_sessions' WHERE EXISTS (SELECT 1 FROM public.ingest_sessions WHERE user_id = p_user_id)
  UNION ALL SELECT 'ingest_output_keys' WHERE EXISTS (SELECT 1 FROM public.ingest_output_keys WHERE user_id = p_user_id)
  UNION ALL SELECT 'live_sessions' WHERE EXISTS (SELECT 1 FROM public.live_sessions WHERE user_id = p_user_id)
  UNION ALL SELECT 'obs_plugin_instances' WHERE EXISTS (SELECT 1 FROM public.obs_plugin_instances WHERE user_id = p_user_id)
  UNION ALL SELECT 'plugin_sessions' WHERE EXISTS (SELECT 1 FROM public.plugin_sessions WHERE user_id = p_user_id)
  UNION ALL SELECT 'user_assets' WHERE EXISTS (SELECT 1 FROM public.user_assets WHERE user_id = p_user_id)
  UNION ALL SELECT 'user_storage_usage' WHERE EXISTS (SELECT 1 FROM public.user_storage_usage WHERE user_id = p_user_id)
$$;
-- Their overlay items, which hang on the scene.
CREATE FUNCTION pg_temp.fixture_rows(p_ids uuid[]) RETURNS SETOF text LANGUAGE sql AS $$
  SELECT 'overlay_items' WHERE EXISTS (SELECT 1 FROM public.overlay_items WHERE id = ANY (p_ids))
  UNION ALL SELECT 'clip_folders' WHERE EXISTS (SELECT 1 FROM public.clip_folders WHERE id = ANY (p_ids))
$$;
-- The tables that hang on the Twitch channel.
CREATE FUNCTION pg_temp.channel_rows(p_twitch_user_id text) RETURNS SETOF text LANGUAGE sql AS $$
  SELECT 'vods' WHERE EXISTS (SELECT 1 FROM public.vods WHERE broadcaster_id = p_twitch_user_id)
  UNION ALL SELECT 'stream_events' WHERE EXISTS (SELECT 1 FROM public.stream_events WHERE broadcaster_id = p_twitch_user_id)
  UNION ALL SELECT 'stream_viewer_counts' WHERE EXISTS (SELECT 1 FROM public.stream_viewer_counts WHERE broadcaster_id = p_twitch_user_id)
  UNION ALL SELECT 'broadcaster_live_status' WHERE EXISTS (SELECT 1 FROM public.broadcaster_live_status WHERE broadcaster_id = p_twitch_user_id)
  UNION ALL SELECT 'system_events' WHERE EXISTS (SELECT 1 FROM public.system_events WHERE broadcaster_id = p_twitch_user_id)
  UNION ALL SELECT 'pending_clips' WHERE EXISTS (SELECT 1 FROM public.pending_clips WHERE broadcaster_id = p_twitch_user_id)
  UNION ALL SELECT 'commands' WHERE EXISTS (SELECT 1 FROM public.commands WHERE channel_id = p_twitch_user_id)
$$;
GRANT EXECUTE ON FUNCTION pg_temp.account_rows(uuid), pg_temp.fixture_rows(uuid[]), pg_temp.channel_rows(text) TO service_role;

-- The fixtures are there before anything is deleted.
SELECT is((SELECT count(*)::int FROM pg_temp.account_rows('61300000-0000-4000-8000-0000000000d1')), 24,
  'the account without Twitch starts with rows in every table it can have');
SELECT is((SELECT count(*)::int FROM pg_temp.account_rows('61300000-0000-4000-8000-0000000000a1'))
        + (SELECT count(*)::int FROM pg_temp.channel_rows('9613001001')), 33,
  'the Twitch account starts with rows in every table it can have');

-- Shape and grants ---------------------------------------------------------------
SELECT results_eq(
  $$SELECT conrelid::regclass::text FROM pg_constraint
    WHERE conname IN ('clip_folders_user_id_fkey', 'overlay_widgets_user_id_fkey',
                      'overlay_widget_instances_user_id_fkey', 'overlay_widget_library_entries_user_id_fkey')
      AND connamespace = 'public'::regnamespace AND confrelid = 'auth.users'::regclass
      AND confdeltype = 'c' AND convalidated
    ORDER BY 1$$,
  ARRAY['clip_folders', 'overlay_widget_instances', 'overlay_widget_library_entries', 'overlay_widgets'],
  'folders, widgets, widget instances and library entries go with their sign-in account');
SELECT is(
  (SELECT proconfig FROM pg_proc WHERE oid = 'public.delete_user_data_by_user_id(uuid, text, uuid)'::regprocedure),
  ARRAY['search_path=""'], 'delete_user_data_by_user_id uses an empty search_path');
SELECT is(
  (SELECT proconfig FROM pg_proc WHERE oid = 'public.delete_user_data(text, text, uuid)'::regprocedure),
  ARRAY['search_path=""'], 'delete_user_data uses an empty search_path');
SELECT ok(NOT has_function_privilege('anon', 'public.delete_user_data_by_user_id(uuid, text, uuid)', 'EXECUTE'),
  'anon cannot delete accounts by user id');
SELECT ok(NOT has_function_privilege('authenticated', 'public.delete_user_data_by_user_id(uuid, text, uuid)', 'EXECUTE'),
  'authenticated cannot delete accounts by user id');
SELECT ok(has_function_privilege('service_role', 'public.delete_user_data_by_user_id(uuid, text, uuid)', 'EXECUTE'),
  'the service role deletes accounts by user id');

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"61300000-0000-4000-8000-0000000000d1","role":"authenticated","aal":"aal2"}';
SELECT throws_ok($$SELECT public.delete_user_data_by_user_id('61300000-0000-4000-8000-0000000000d1')$$, '42501', NULL,
  'a signed-in user cannot call it, not even for their own account');
RESET ROLE;

-- An account without a Twitch link ------------------------------------------------
SET LOCAL ROLE service_role;
SELECT is(public.delete_user_data_by_user_id('61300000-0000-4000-8000-00000000ffff'), NULL, 'an unknown user id deletes nothing');
SELECT is(public.delete_user_data_by_user_id('61300000-0000-4000-8000-0000000000d1', 'inactive'),
  '61300000-0000-4000-8000-0000000000d1'::uuid, 'the account without Twitch is deleted and its id returned');
SELECT is_empty($$SELECT * FROM pg_temp.account_rows('61300000-0000-4000-8000-0000000000d1')$$,
  'none of its rows are left');
SELECT is_empty($$SELECT * FROM pg_temp.fixture_rows(ARRAY[
    '61300000-0000-4000-8000-0000000000d2', '61300000-0000-4000-8000-0000000000d3',
    '61300000-0000-4000-8000-0000000000d4', '61300000-0000-4000-8000-0000000000d6']::uuid[])$$,
  'its folder, subfolder, sub-subfolder and overlay item are gone');
SELECT is_empty(
  $$SELECT 1 FROM public.discord_daily_activity WHERE user_id = '961300000000000d1'
    UNION ALL SELECT 1 FROM public.discord_voice_sessions WHERE user_id = '961300000000000d1'
    UNION ALL SELECT 1 FROM public.discord_guild_members WHERE user_id = '961300000000000d1'$$,
  'the linked Discord member''s activity, voice sessions and membership are gone');
SELECT results_eq(
  $$SELECT opener_discord_user_id, opener_name, subject, description, opener_user_id::text
    FROM public.discord_tickets WHERE id = '61300000-0000-4000-8000-0000000000d9'$$,
  $$VALUES ('deleted', 'Deleted user', 'Removed', '', NULL::text)$$,
  'their ticket stays, without their name or what they wrote');
SELECT results_eq(
  $$SELECT author_name, content FROM public.discord_ticket_messages
    WHERE ticket_id = '61300000-0000-4000-8000-0000000000d9' AND NOT author_is_bot ORDER BY message_id$$,
  $$VALUES ('Deleted user', ''), ('delbyid_staff', 'Staff reply')$$,
  'their ticket message is emptied and the staff reply stays');
SELECT results_eq(
  $$SELECT message_id, content, embeds->0->>'description', jsonb_array_length(embeds), jsonb_array_length(attachments)
    FROM public.discord_ticket_messages
    WHERE ticket_id = '61300000-0000-4000-8000-0000000000d9' AND author_is_bot ORDER BY message_id$$,
  $$VALUES ('card-d9', '', NULL, 0, 0), ('reply-d9', '', 'Staff answer', 1, 0)$$,
  'the card with their form is emptied and the reply staff sent from the dashboard stays');
SELECT is_empty(
  $$SELECT 1 FROM public.discord_ticket_answers WHERE ticket_id = '61300000-0000-4000-8000-0000000000d9'$$,
  'their form answers are gone');
SELECT results_eq(
  $$SELECT type, detail FROM public.discord_ticket_events
    WHERE ticket_id = '61300000-0000-4000-8000-0000000000d9' ORDER BY type$$,
  $$VALUES ('feedback_submitted', '{"rating":4}'::jsonb), ('priority_changed', '{"from":"low","to":"high"}'::jsonb),
           ('renamed', '{}'::jsonb)$$,
  'their ticket''s timeline keeps its entries, without their feedback comment or the renamed subjects');
SELECT results_eq(
  $$SELECT event_type, payload->>'change', payload ?| ARRAY['title', 'description', 'from', 'to'], payload->>'text_purged'
    FROM public.platform_events
    WHERE subject_user_id = '61300000-0000-4000-8000-0000000000d1' AND event_type IN ('feedback.submitted', 'ticket.updated')
    ORDER BY event_type, payload->>'change'$$,
  $$VALUES ('feedback.submitted', NULL, false, 'true'), ('ticket.updated', 'priority_changed', true, NULL),
           ('ticket.updated', 'renamed', false, 'true')$$,
  'the event log loses their feedback title and the renamed subjects, and keeps a priority change as it was');
SELECT results_eq(
  $$SELECT changed_by_discord_id FROM public.discord_settings_audit
    WHERE guild_id = '9613000000000000g1' ORDER BY changed_by_discord_id NULLS FIRST$$,
  $$VALUES (NULL::text), ('961300000000000e9')$$,
  'a settings change they made stays, without their Discord id');
SELECT results_eq(
  $$SELECT payload->>'reason', payload->>'discord_user_id', payload ? 'twitch_user_id' FROM public.platform_events
    WHERE event_type = 'user.deleted' AND subject_user_id = '61300000-0000-4000-8000-0000000000d1'$$,
  $$VALUES ('inactive', '961300000000000d1', false)$$, 'the deletion is logged with its reason');
SELECT is_empty(
  $$SELECT 1 FROM public.platform_events WHERE event_type IN ('admin.role_revoked', 'discord.unlinked')
      AND subject_user_id = '61300000-0000-4000-8000-0000000000d1'$$,
  'the roles and the Discord link going with the account log no revoke and no unlink');

-- A second run finds nothing to do.
SELECT is(public.delete_user_data_by_user_id('61300000-0000-4000-8000-0000000000d1', 'inactive'), NULL,
  'a second run returns nothing');
SELECT is((SELECT count(*)::int FROM public.platform_events
    WHERE event_type = 'user.deleted' AND subject_user_id = '61300000-0000-4000-8000-0000000000d1'), 1,
  'and does not log the deletion again');
RESET ROLE;
SELECT lives_ok($$DELETE FROM auth.users WHERE id = '61300000-0000-4000-8000-0000000000d1'$$,
  'its sign-in account can be removed afterwards');

-- An account with a Twitch link ---------------------------------------------------
SET LOCAL ROLE service_role;
SELECT is(public.delete_user_data_by_user_id('61300000-0000-4000-8000-0000000000a1', 'admin', '61300000-0000-4000-8000-0000000000e1'),
  '61300000-0000-4000-8000-0000000000a1'::uuid, 'the Twitch account is deleted and its id returned');
SELECT is_empty($$SELECT * FROM pg_temp.account_rows('61300000-0000-4000-8000-0000000000a1')$$,
  'none of its rows are left');
SELECT is_empty($$SELECT * FROM pg_temp.channel_rows('9613001001')$$, 'none of its channel''s rows are left');
SELECT is_empty($$SELECT * FROM pg_temp.fixture_rows(ARRAY[
    '61300000-0000-4000-8000-0000000000a2', '61300000-0000-4000-8000-0000000000a3',
    '61300000-0000-4000-8000-0000000000a4', '61300000-0000-4000-8000-0000000000a6']::uuid[])$$,
  'its folder, subfolder, sub-subfolder and overlay item are gone');
SELECT results_eq(
  $$SELECT twitch_clip_id, user_id IS NULL, video_id IS NULL FROM public.clips WHERE twitch_clip_id LIKE 'delbyid-t-%'$$,
  $$VALUES ('delbyid-t-shared', true, true)$$,
  'only the clip another user filed stays, detached from the account and its stream');
SELECT results_eq(
  $$SELECT payload->>'reason', payload->>'twitch_user_id', actor_user_id::text FROM public.platform_events
    WHERE event_type = 'user.deleted' AND subject_user_id = '61300000-0000-4000-8000-0000000000a1'$$,
  $$VALUES ('admin', '9613001001', '61300000-0000-4000-8000-0000000000e1')$$,
  'the deletion is logged with its reason, channel and actor');
RESET ROLE;
SELECT lives_ok($$DELETE FROM auth.users WHERE id = '61300000-0000-4000-8000-0000000000a1'$$,
  'its sign-in account can be removed afterwards');

-- A sign-in account removed on its own ----------------------------------------------
SELECT lives_ok($$DELETE FROM auth.users WHERE id = '61300000-0000-4000-8000-0000000000c1'$$,
  'a sign-in account with nested folders, widgets, library entries and a media file can be removed');
SELECT is_empty(
  $$SELECT * FROM pg_temp.account_rows('61300000-0000-4000-8000-0000000000c1')
    UNION ALL SELECT * FROM pg_temp.fixture_rows(ARRAY[
      '61300000-0000-4000-8000-0000000000c2', '61300000-0000-4000-8000-0000000000c3',
      '61300000-0000-4000-8000-0000000000c4', '61300000-0000-4000-8000-0000000000c6']::uuid[])$$,
  'and its rows go with it');

-- Everyone else ---------------------------------------------------------------------
SELECT results_eq(
  $$SELECT (SELECT detail->>'comment' FROM public.discord_ticket_events WHERE ticket_id = '61300000-0000-4000-8000-0000000000e9'),
           (SELECT payload->>'from' FROM public.platform_events
             WHERE event_type = 'ticket.updated' AND subject_user_id = '61300000-0000-4000-8000-0000000000e1')$$,
  $$VALUES ('Their comment', 'K subject')$$,
  'another member''s ticket timeline and another account''s renamed ticket keep their text');
SELECT results_eq(
  $$SELECT (SELECT count(*) FROM pg_temp.account_rows('61300000-0000-4000-8000-0000000000e1'))::int,
           (SELECT count(*) FROM pg_temp.channel_rows('9613001002'))::int,
           (SELECT count(*) FROM public.clip_folder_junction WHERE folder_id = '61300000-0000-4000-8000-0000000000e2')::int,
           (SELECT count(*) FROM public.discord_daily_activity WHERE user_id = '961300000000000e9')::int
         + (SELECT count(*) FROM public.discord_voice_sessions WHERE user_id = '961300000000000e9')::int
         + (SELECT count(*) FROM public.discord_guild_members WHERE user_id = '961300000000000e9')::int$$,
  $$VALUES (18, 3, 1, 3)$$,
  'the other account and the other Discord member keep everything');
SELECT results_eq(
  $$SELECT m.content, m.embeds->0->>'title', jsonb_array_length(m.attachments), a.value
    FROM public.discord_ticket_messages m JOIN public.discord_ticket_answers a USING (ticket_id)
    WHERE m.message_id = 'card-e9'$$,
  $$VALUES ('<@member>', 'What they asked', 1, 'Their answer')$$,
  'another member''s ticket keeps its card and its answers');
DELETE FROM public.user_assets WHERE user_id = '61300000-0000-4000-8000-0000000000e1';
SELECT is((SELECT used_bytes::int FROM public.user_storage_usage WHERE user_id = '61300000-0000-4000-8000-0000000000e1'), 0,
  'deleting a file lowers the storage the account uses');

SELECT * FROM finish();
ROLLBACK;
