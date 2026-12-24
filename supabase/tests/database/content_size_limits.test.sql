-- Size limits on stored content (20270207120000) and the number of rows one
-- owner can hold (20270207120100): custom widgets, clip folders, pending
-- clips, the linked Discord account, CMS authors and chat command rows.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(44);

-- link_discord_integration still finishes a link by itself here, as in the first
-- day of 20270226210000. A database that is older than that stopped doing so.
CREATE OR REPLACE FUNCTION public.previous_web_app_finishes_links() RETURNS boolean
  LANGUAGE sql STABLE SET search_path = '' AS 'SELECT true';

-- Fixtures (as postgres). Two Twitch signups: the signup triggers write the
-- integrations_twitch rows the command and pending clip policies read.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('c5100000-0000-4000-8000-0000000000a1', 'size-a@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9951000001","nickname":"size_streamer_a"}'),
  ('c5100000-0000-4000-8000-0000000000b1', 'size-b@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9951000002","nickname":"size_streamer_b"}');
INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
  VALUES ('9951000001', 'c5100000-0000-4000-8000-0000000000a1', '{"provider_id":"9951000001","nickname":"size_streamer_a"}', 'twitch');
INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
  VALUES ('995100000000000001', 'c5100000-0000-4000-8000-0000000000a1', jsonb_build_object(
    'sub', '995100000000000001', 'full_name', repeat('é', 100),
    'avatar_url', 'https://cdn.discordapp.com/avatars/995100000000000001/' || repeat('a', 32) || '.png'), 'discord');
INSERT INTO public.cms_authors (id, slug, name)
  VALUES ('c5100000-0000-4000-8000-0000000000c1', 'pgtap-size-author', 'Size Author');

SELECT ok(NOT has_function_privilege('authenticated', 'public.enforce_owner_row_cap()', 'EXECUTE'),
  'users cannot call the row cap function');
SELECT ok(NOT has_function_privilege('anon', 'public.enforce_owner_row_cap()', 'EXECUTE'),
  'anon cannot call the row cap function');

-- Sizes, as the owner ------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"c5100000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

-- Custom widgets
SELECT lives_ok(
  $$INSERT INTO public.overlay_widgets (id, user_id, name, description, html, js, extra_css, fields, tags)
    VALUES ('c5100000-0000-4000-8000-0000000000a2', 'c5100000-0000-4000-8000-0000000000a1',
            repeat('é', 200), repeat('é', 2000), repeat('é', 500000), repeat('a', 500000), repeat('a', 500000),
            jsonb_build_object('title', jsonb_build_object('type', 'text', 'label', repeat('a', 500000))),
            (SELECT array_agg(repeat('é', 50)) FROM generate_series(1, 20)))$$,
  'a widget at every limit the editor allows is stored, whatever its bytes');
SELECT throws_ok(
  $$UPDATE public.overlay_widgets SET name = repeat('a', 201) WHERE id = 'c5100000-0000-4000-8000-0000000000a2'$$,
  '23514', NULL, 'a widget name stops at 200 characters');
SELECT throws_ok(
  $$UPDATE public.overlay_widgets SET description = repeat('a', 2001) WHERE id = 'c5100000-0000-4000-8000-0000000000a2'$$,
  '23514', NULL, 'a widget description stops at 2000 characters');
SELECT throws_ok(
  $$UPDATE public.overlay_widgets SET html = repeat('a', 500001) WHERE id = 'c5100000-0000-4000-8000-0000000000a2'$$,
  '23514', NULL, 'widget html stops at 500 000 characters');
SELECT throws_ok(
  $$UPDATE public.overlay_widgets SET js = repeat('a', 500001) WHERE id = 'c5100000-0000-4000-8000-0000000000a2'$$,
  '23514', NULL, 'widget js stops at 500 000 characters');
SELECT throws_ok(
  $$UPDATE public.overlay_widgets SET extra_css = repeat('a', 500001) WHERE id = 'c5100000-0000-4000-8000-0000000000a2'$$,
  '23514', NULL, 'widget css stops at 500 000 characters');
SELECT throws_ok(
  $$UPDATE public.overlay_widgets SET fields = jsonb_build_object('note', repeat('a', 1048576)) WHERE id = 'c5100000-0000-4000-8000-0000000000a2'$$,
  '23514', NULL, 'widget fields stop at 1 MB of JSON text, however well they compress');
SELECT throws_ok(
  $$UPDATE public.overlay_widgets SET tags = (SELECT array_agg('t' || i) FROM generate_series(1, 21) i) WHERE id = 'c5100000-0000-4000-8000-0000000000a2'$$,
  '23514', NULL, 'a widget takes at most 20 tags');
SELECT throws_ok(
  $$UPDATE public.overlay_widgets SET tags = ARRAY[repeat('a', 1001)] WHERE id = 'c5100000-0000-4000-8000-0000000000a2'$$,
  '23514', NULL, 'widget tags stop at 1000 characters together');
SELECT throws_ok(
  $$UPDATE public.overlay_widgets SET preview_url = repeat('a', 2049) WHERE id = 'c5100000-0000-4000-8000-0000000000a2'$$,
  '23514', NULL, 'a widget preview URL stops at 2048 characters');

-- Clip folders
SELECT lives_ok(
  $$INSERT INTO public.clip_folders (id, user_id, name, href)
    VALUES ('c5100000-0000-4000-8000-0000000000a3', 'c5100000-0000-4000-8000-0000000000a1', repeat('a', 255), repeat('a', 8192))$$,
  'a folder name of 255 characters and an href of 8192 are stored');
SELECT throws_ok(
  $$UPDATE public.clip_folders SET name = repeat('a', 256) WHERE id = 'c5100000-0000-4000-8000-0000000000a3'$$,
  '23514', NULL, 'a folder name stops at 255 characters');
SELECT throws_ok(
  $$UPDATE public.clip_folders SET href = repeat('a', 8193) WHERE id = 'c5100000-0000-4000-8000-0000000000a3'$$,
  '23514', NULL, 'a folder href stops at 8192 characters');

-- Pending clips (server only)
SET LOCAL ROLE service_role;
SELECT lives_ok(
  $$INSERT INTO public.pending_clips (clip_id, broadcaster_id) VALUES (repeat('a', 128), '9951000001')$$,
  'a pending clip with the longest Twitch clip id is stored');
SELECT throws_ok(
  $$INSERT INTO public.pending_clips (clip_id, broadcaster_id) VALUES (repeat('a', 201), '9951000001')$$,
  '23514', NULL, 'a pending clip id stops at 200 characters');
SELECT throws_ok(
  $$INSERT INTO public.pending_clips (clip_id, broadcaster_id, error_message) VALUES ('size-clip', '9951000001', repeat('a', 2001))$$,
  '23514', NULL, 'a pending clip error message stops at 2000 characters');

SET LOCAL ROLE authenticated;

-- Linked Discord account: the link takes the name and avatar from the identity
SELECT lives_ok(
  $$SELECT public.link_discord_integration('995100000000000001')$$,
  'linking Discord with a 100-character name works');
RESET ROLE;
SELECT throws_ok(
  $$UPDATE public.integrations_discord SET discord_username = repeat('a', 101) WHERE discord_user_id = '995100000000000001'$$,
  '23514', NULL, 'a Discord name stops at 100 characters');
SELECT throws_ok(
  $$UPDATE public.integrations_discord SET avatar = repeat('a', 501) WHERE discord_user_id = '995100000000000001'$$,
  '23514', NULL, 'a Discord avatar URL stops at 500 characters');
SELECT is((SELECT char_length(discord_username) FROM public.integrations_discord WHERE discord_user_id = '995100000000000001'), 100,
  'the refused changes left the stored name as it was');

-- CMS authors (staff, through the service role)
SELECT lives_ok(
  $$UPDATE public.cms_authors
    SET social_links = (SELECT jsonb_object_agg(k, 'https://example.com/' || repeat('a', 18400)) FROM unnest(ARRAY['twitch', 'youtube', 'x', 'bluesky', 'website']) k)
    WHERE id = 'c5100000-0000-4000-8000-0000000000c1'$$,
  'five author links at their longest are stored');
SELECT throws_ok(
  $$UPDATE public.cms_authors SET social_links = jsonb_build_object('website', repeat('a', 131072)) WHERE id = 'c5100000-0000-4000-8000-0000000000c1'$$,
  '23514', NULL, 'author links stop at 128 KB of JSON text');

-- Row caps -----------------------------------------------------------------------------
-- A starts each list one short of its cap (one widget and one folder already exist).
INSERT INTO public.clip_folders (user_id, name, href)
  SELECT 'c5100000-0000-4000-8000-0000000000a1', 'folder-' || i, 'folder-' || i FROM generate_series(1, 998) i;
INSERT INTO public.overlay_widgets (user_id, name)
  SELECT 'c5100000-0000-4000-8000-0000000000a1', 'widget-' || i FROM generate_series(1, 998) i;
-- Signing up already gave the channel a row per default command.
INSERT INTO public.commands (channel_id, default_command_id)
  SELECT '9951000001', (SELECT id FROM public.default_chat_commands ORDER BY id LIMIT 1)
  FROM generate_series(1, 999 - (SELECT count(*)::int FROM public.commands WHERE channel_id = '9951000001'));

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"c5100000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT lives_ok(
  $$INSERT INTO public.clip_folders (id, user_id, name, href)
    VALUES ('c5100000-0000-4000-8000-0000000000a4', 'c5100000-0000-4000-8000-0000000000a1', 'folder-1000', 'folder-1000')$$,
  'the 1000th clip folder is stored');
SELECT throws_ok(
  $$INSERT INTO public.clip_folders (user_id, name, href) VALUES ('c5100000-0000-4000-8000-0000000000a1', 'folder-1001', 'folder-1001')$$,
  '23514', 'clip_folders row limit reached (1000)', 'the 1001st clip folder is refused');
SELECT lives_ok(
  $$INSERT INTO public.clip_folders (id, user_id, name, href)
    VALUES ('c5100000-0000-4000-8000-0000000000a4', 'c5100000-0000-4000-8000-0000000000a1', 'folder-1000', 'folder-1000')
    ON CONFLICT (id) DO UPDATE SET name = 'renamed', href = 'renamed'$$,
  'at the cap, writing a folder that already exists still works');
SELECT lives_ok($$DELETE FROM public.clip_folders WHERE id = 'c5100000-0000-4000-8000-0000000000a4'$$, 'a folder can be deleted at the cap');
SELECT lives_ok(
  $$INSERT INTO public.clip_folders (user_id, name, href) VALUES ('c5100000-0000-4000-8000-0000000000a1', 'folder-again', 'folder-again')$$,
  'which makes room for a new one');

SELECT lives_ok(
  $$INSERT INTO public.overlay_widgets (user_id, name) VALUES ('c5100000-0000-4000-8000-0000000000a1', 'widget-1000')$$,
  'the 1000th custom widget is stored');
SELECT throws_ok(
  $$INSERT INTO public.overlay_widgets (user_id, name) VALUES ('c5100000-0000-4000-8000-0000000000a1', 'widget-1001')$$,
  '23514', 'overlay_widgets row limit reached (1000)', 'the 1001st custom widget is refused');
SELECT lives_ok(
  $$UPDATE public.overlay_widgets SET description = 'edited' WHERE id = 'c5100000-0000-4000-8000-0000000000a2'$$,
  'at the cap, existing widgets can still be edited');

SELECT lives_ok(
  $$INSERT INTO public.commands (channel_id, default_command_id)
    VALUES ('9951000001', (SELECT id FROM public.default_chat_commands ORDER BY id LIMIT 1))$$,
  'the 1000th command row of a channel is stored');
SELECT throws_ok(
  $$INSERT INTO public.commands (channel_id, default_command_id)
    VALUES ('9951000001', (SELECT id FROM public.default_chat_commands ORDER BY id LIMIT 1))$$,
  '23514', 'commands row limit reached (1000)', 'the 1001st command row of a channel is refused');
SELECT lives_ok(
  $$UPDATE public.commands SET enabled = false WHERE channel_id = '9951000001'$$,
  'at the cap, command rows can still be switched');

-- Another owner has their own count.
SET LOCAL "request.jwt.claims" TO '{"sub":"c5100000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT lives_ok(
  $$INSERT INTO public.clip_folders (user_id, name, href) VALUES ('c5100000-0000-4000-8000-0000000000b1', 'b-folder', 'b-folder')$$,
  'another user still creates a folder');
SELECT lives_ok(
  $$INSERT INTO public.overlay_widgets (user_id, name) VALUES ('c5100000-0000-4000-8000-0000000000b1', 'b-widget')$$,
  'another user still creates a widget');
SELECT lives_ok(
  $$INSERT INTO public.commands (channel_id, default_command_id)
    VALUES ('9951000002', (SELECT id FROM public.default_chat_commands ORDER BY id LIMIT 1))$$,
  'another channel still gets a command row');
SELECT throws_ok(
  $$INSERT INTO public.clip_folders (user_id, name, href)
    SELECT 'c5100000-0000-4000-8000-0000000000b1', 'bulk-' || i, 'bulk-' || i FROM generate_series(1, 1000) i$$,
  '23514', NULL, 'one statement cannot go past the cap either');
SELECT is((SELECT count(*)::int FROM public.clip_folders), 1, 'and stores none of its rows');
SELECT throws_ok(
  $$INSERT INTO public.clip_folders (user_id, name, href) VALUES ('c5100000-0000-4000-8000-0000000000a1', 'not-mine', 'not-mine')$$,
  '42501', NULL, 'a user at no cap still cannot insert for another user');

-- Server code is not counted against the cap: it inserts for many owners at once.
-- Channel A, at its cap, is missing one default command.
RESET ROLE;
UPDATE public.commands SET default_command_id = (SELECT id FROM public.default_chat_commands ORDER BY id LIMIT 1)
  WHERE id = (SELECT id FROM public.commands WHERE channel_id = '9951000001'
    AND default_command_id <> (SELECT id FROM public.default_chat_commands ORDER BY id LIMIT 1) LIMIT 1);
SET LOCAL ROLE service_role;
SET LOCAL "request.jwt.claims" TO '{"role":"service_role"}';
SELECT lives_ok(
  $$INSERT INTO public.clip_folders (user_id, name, href) VALUES ('c5100000-0000-4000-8000-0000000000a1', 'by-server', 'by-server')$$,
  'the service role still inserts a folder for a user at the cap');
SELECT lives_ok(
  $$SELECT public.sync_default_commands_for_channels()$$,
  'the default command sync still runs with a channel at the cap');
SELECT is((SELECT count(*)::int FROM public.commands WHERE channel_id = '9951000001'), 1001,
  'and gives that channel its missing command');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
