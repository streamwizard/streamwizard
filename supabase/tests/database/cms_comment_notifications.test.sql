-- Comments and review requests as platform events for the Discord log channel.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(36);

CREATE FUNCTION pg_temp.u(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('a8600000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.c(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('c8600000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.e(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('e8600000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;

-- 1 writes. 2 is an admin with Discord, 3 one without, 4 has Discord but isn't an admin, 5 is another admin with Discord.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
  SELECT pg_temp.u(n), 'cms-notify-' || n || '@example.com', '{"provider":"email"}', '{}' FROM generate_series(1, 5) n;
INSERT INTO public.user_roles (user_id, role) SELECT pg_temp.u(n), 'admin' FROM unnest(ARRAY[1, 2, 3, 5]) n;
INSERT INTO public.integrations (user_id) SELECT pg_temp.u(n) FROM generate_series(1, 5) n ON CONFLICT (user_id) DO NOTHING;
INSERT INTO public.integrations_twitch (user_id, twitch_username, twitch_user_id, profile_image_url)
  VALUES (pg_temp.u(1), 'cms_notify_lee', '9868600001', 'https://example.com/lee.png');
INSERT INTO public.integrations_discord (user_id, discord_user_id, discord_username)
  SELECT pg_temp.u(n), '98686000000000000' || n, 'cms_notify_' || n FROM unnest(ARRAY[1, 2, 4, 5]) n;
INSERT INTO public.cms_content (id, type, title, slug, body_text) VALUES
  (pg_temp.e(1), 'guide', 'Set up OBS', 'notify-set-up-obs', 'words'),
  (pg_temp.e(2), 'blog', 'Another post', 'notify-another-post', 'words');

CREATE FUNCTION pg_temp.events(p_type text) RETURNS SETOF public.platform_events LANGUAGE sql AS $$
  SELECT * FROM public.platform_events
  WHERE event_type = p_type AND payload->>'content_id' IN (pg_temp.e(1)::text, pg_temp.e(2)::text) ORDER BY id $$;
CREATE FUNCTION pg_temp.payload(p_comment int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT payload FROM pg_temp.events('content.commented') WHERE payload->>'comment_id' = pg_temp.c(p_comment)::text $$;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;
SET LOCAL ROLE service_role;

-- A comment ----------------------------------------------------------------------
SELECT is((public.cms_add_comment(pg_temp.c(1), pg_temp.e(1), pg_temp.u(1), 'Hi', NULL, 'audio', NULL, 'Audio')).id, pg_temp.c(1), 'a comment is stored under the id it came with');
SELECT results_eq('SELECT content_id, anchor, parent_id, body, created_by FROM public.cms_comments WHERE id = pg_temp.c(1)',
  $$SELECT pg_temp.e(1), 'audio', NULL::uuid, 'Hi', pg_temp.u(1)$$, 'with everything it says');
SELECT is(pg_temp.payload(1), jsonb_build_object(
  'content_id', pg_temp.e(1), 'content_type', 'guide', 'title', 'Set up OBS', 'slug', 'notify-set-up-obs',
  'actor_twitch_username', 'cms_notify_lee', 'actor_avatar_url', 'https://example.com/lee.png',
  'comment_id', pg_temp.c(1), 'reply', false, 'section', 'Audio', 'quote', NULL, 'excerpt', 'Hi', 'mention_discord_ids', '[]'::jsonb
), 'its event says who, where and what');
SELECT results_eq($$SELECT actor_user_id, subject_user_id, status FROM pg_temp.events('content.commented')$$,
  $$SELECT pg_temp.u(1), NULL::uuid, 'pending'$$, 'and waits for the bot');

SELECT public.cms_add_comment(pg_temp.c(2), pg_temp.e(1), pg_temp.u(2), repeat('é', 201), NULL, NULL, pg_temp.c(1));
SELECT is(pg_temp.payload(2)->>'excerpt', repeat('é', 200) || '…', 'a long comment is cut to 200 characters');
SELECT is(pg_temp.payload(2)->'reply', 'true'::jsonb, 'a reply says it is one');
SELECT public.cms_add_comment(pg_temp.c(3), pg_temp.e(1), pg_temp.u(2), repeat('x', 200));
SELECT is(pg_temp.payload(3)->>'excerpt', repeat('x', 200), '200 characters fit');

-- The same one again ---------------------------------------------------------------
SELECT is((public.cms_add_comment(pg_temp.c(1), pg_temp.e(1), pg_temp.u(1), 'Hi', NULL, 'audio', NULL, 'Audio')).id, pg_temp.c(1), 'sending a comment again returns the stored one');
SELECT is((SELECT count(*)::int FROM public.cms_comments WHERE content_id = pg_temp.e(1)), 3, 'without a second comment');
SELECT is((SELECT count(*)::int FROM pg_temp.events('content.commented')), 3, 'or a second event');
SELECT throws_ok($$SELECT public.cms_add_comment(pg_temp.c(1), pg_temp.e(1), pg_temp.u(2), 'Hi')$$, '23505', NULL, 'someone else can''t use its id');
SELECT throws_ok($$SELECT public.cms_add_comment(pg_temp.c(1), pg_temp.e(2), pg_temp.u(1), 'Hi')$$, '23505', NULL, 'nor can it be used on another post');
SELECT throws_ok($$SELECT public.cms_add_comment(pg_temp.c(1), pg_temp.e(1), pg_temp.u(1), 'Something else')$$, '23505', NULL, 'or for another text, which would be lost');
SELECT is((SELECT count(*)::int FROM pg_temp.events('content.commented')), 3, 'none of which is news');

-- Mentions ----------------------------------------------------------------------------
SELECT public.cms_add_comment(pg_temp.c(4), pg_temp.e(1), pg_temp.u(1), 'You two', p_mentions => ARRAY[pg_temp.u(2), pg_temp.u(5), pg_temp.u(2)]);
SELECT is(pg_temp.payload(4)->'mention_discord_ids', '["986860000000000002", "986860000000000005"]'::jsonb, 'mentioned admins are listed by their Discord id, once');
SELECT public.cms_add_comment(pg_temp.c(5), pg_temp.e(1), pg_temp.u(1), 'Me', p_mentions => ARRAY[pg_temp.u(1)]);
SELECT is(pg_temp.payload(5)->'mention_discord_ids', '[]'::jsonb, 'mentioning yourself notifies nobody');
SELECT public.cms_add_comment(pg_temp.c(6), pg_temp.e(1), pg_temp.u(1), 'No Discord', p_mentions => ARRAY[pg_temp.u(3)]);
SELECT is(pg_temp.payload(6)->'mention_discord_ids', '[]'::jsonb, 'nor does an admin without Discord');
SELECT public.cms_add_comment(pg_temp.c(7), pg_temp.e(1), pg_temp.u(1), 'Not an admin', p_mentions => ARRAY[pg_temp.u(4), gen_random_uuid(), NULL]);
SELECT is(pg_temp.payload(7)->'mention_discord_ids', '[]'::jsonb, 'nor someone who isn''t an admin');
SELECT public.cms_add_comment(pg_temp.c(8), pg_temp.e(1), pg_temp.u(1), '@everyone <@986860000000000002> <@&986860000000000005>');
SELECT is(pg_temp.payload(8)->'mention_discord_ids', '[]'::jsonb, 'nor what the comment itself says');

-- Review --------------------------------------------------------------------------------
SELECT is(public.cms_set_review_state(pg_temp.e(1), 'requested', pg_temp.u(1)), true, 'asking for a read');
SELECT is((SELECT payload FROM pg_temp.events('content.review_changed')), jsonb_build_object(
  'content_id', pg_temp.e(1), 'content_type', 'guide', 'title', 'Set up OBS', 'slug', 'notify-set-up-obs',
  'actor_twitch_username', 'cms_notify_lee', 'actor_avatar_url', 'https://example.com/lee.png',
  'state', 'requested', 'mention_discord_ids', '[]'::jsonb
), 'has an event');
SELECT public.cms_set_review_state(pg_temp.e(1), 'requested', pg_temp.u(2));
SELECT is((SELECT count(*)::int FROM pg_temp.events('content.review_changed')), 1, 'asking twice has one');
SELECT public.cms_set_review_state(pg_temp.e(1), 'changes', pg_temp.u(2));
SELECT is((SELECT array_agg(payload->>'state') FROM pg_temp.events('content.review_changed')), ARRAY['requested', 'changes'], 'asking for changes has one too');
SELECT public.cms_set_review_state(pg_temp.e(1), 'approved', pg_temp.u(2)), public.cms_set_review_state(pg_temp.e(1), 'none', pg_temp.u(2));
SELECT is((SELECT count(*)::int FROM pg_temp.events('content.review_changed')), 2, 'the other states ask nothing of anyone');
RESET ROLE;
SELECT cms_trash(pg_temp.e(2), pg_temp.u(1), NULL);
SET LOCAL ROLE service_role;
SELECT is(public.cms_set_review_state(pg_temp.e(2), 'requested', pg_temp.u(1)), false, 'a post in the trash has no review');
SELECT is((SELECT count(*)::int FROM pg_temp.events('content.review_changed')), 2, 'and no event');
RESET ROLE;

-- When the event can't be queued -------------------------------------------------------------
SET LOCAL client_min_messages TO error;
CREATE OR REPLACE FUNCTION public.emit_platform_event(p_event_type text, p_subject_user_id uuid DEFAULT NULL,
  p_actor_user_id uuid DEFAULT NULL, p_payload jsonb DEFAULT '{}') RETURNS bigint LANGUAGE plpgsql
  AS $f$ BEGIN RAISE EXCEPTION 'the log is down'; END $f$;
SET LOCAL ROLE service_role;
SELECT is((public.cms_add_comment(pg_temp.c(9), pg_temp.e(1), pg_temp.u(1), 'Still here')).body, 'Still here', 'the comment is stored without it');
SELECT is((SELECT body FROM public.cms_comments WHERE id = pg_temp.c(9)), 'Still here', 'and stays');
SELECT is(public.cms_set_review_state(pg_temp.e(1), 'requested', pg_temp.u(1)), true, 'so is the review');
SELECT is((SELECT review_state FROM public.cms_content WHERE id = pg_temp.e(1)), 'requested', 'which stays too');
SELECT is((SELECT count(*)::int FROM pg_temp.events('content.commented')), 8, 'with nothing half queued');
RESET ROLE;

-- Access ----------------------------------------------------------------------------------------
SELECT ok(NOT has_function_privilege('anon', 'public.cms_add_comment(uuid, uuid, uuid, text, uuid, text, uuid, text, uuid[], text, jsonb)', 'EXECUTE'), 'signed out, nobody comments');
SELECT ok(NOT has_function_privilege('authenticated', 'public.cms_add_comment(uuid, uuid, uuid, text, uuid, text, uuid, text, uuid[], text, jsonb)', 'EXECUTE'), 'nor does a signed-in user');
SELECT ok(NOT has_function_privilege('anon', 'public.cms_emit_content_event(text, uuid, uuid, jsonb, uuid[])', 'EXECUTE'), 'or queue an event');
SELECT ok(NOT has_function_privilege('authenticated', 'public.cms_emit_content_event(text, uuid, uuid, jsonb, uuid[])', 'EXECUTE'), 'signed in or not');
SELECT ok(NOT has_function_privilege('authenticated', 'public.cms_set_review_state(uuid, text, uuid)', 'EXECUTE'), 'or review a post');

SELECT * FROM finish();
ROLLBACK;
