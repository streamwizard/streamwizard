-- Reader comments (SW-708): who can read, post, delete and report what, as a
-- visitor, a reader, the comment's owner and an admin.
-- What an admin decides is in reader_comments_moderation.test.sql, what a text
-- may hold in reader_comments_text.test.sql.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(70);

CREATE FUNCTION pg_temp.u(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('a7080000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.c(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('c7080000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.e(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('e7080000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;

-- 1 to 5 are readers with Twitch, 6 has no Twitch, 9 is an admin.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
  SELECT pg_temp.u(n), 'sw708-' || n || '@example.test', '{"provider":"twitch"}',
    jsonb_build_object('nickname', 'sw708_' || n, 'provider_id', '970800000' || n)
  FROM unnest(ARRAY[1, 2, 3, 4, 5, 9]) n;
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
  VALUES (pg_temp.u(6), 'sw708-6@example.test', '{"provider":"email"}', '{}');
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.u(9), 'admin');

-- 1 and 2 are live, 3 is a draft, 4 a live challenge, 5 a live post nobody opened.
INSERT INTO public.cms_authors (id, slug, name) VALUES (pg_temp.u(99), 'sw708-author', 'Author');
INSERT INTO public.cms_content (id, type, title, slug, body_text, challenge)
  SELECT pg_temp.e(n), CASE n WHEN 4 THEN 'challenge' WHEN 2 THEN 'guide' ELSE 'blog' END, 'Post ' || n, 'sw708-post-' || n, 'words', CASE n WHEN 4 THEN '{}'::jsonb END
  FROM generate_series(1, 5) n;
INSERT INTO public.cms_content_authors (content_id, author_id) SELECT pg_temp.e(n), pg_temp.u(99) FROM generate_series(1, 5) n;
INSERT INTO public.cms_content_published (
  content_id, type, slug, title, body, word_count, reading_time_minutes, noindex, is_featured, comments_enabled,
  first_published_at, content_updated_at
) SELECT c.id, c.type, c.slug, c.title, c.body, 1, 1, false, false, true, now(), now()
  FROM public.cms_content c WHERE c.id = pg_temp.e(4);
SELECT public.cms_publish(pg_temp.e(n), pg_temp.u(9), NULL, false) IS NOT NULL FROM unnest(ARRAY[1, 2, 5]) n;

-- Calls as someone: a user number, or null for a visitor (the site's own server).
CREATE FUNCTION pg_temp.become(n int) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    CASE WHEN n IS NULL THEN '' ELSE jsonb_build_object('sub', pg_temp.u(n), 'role', 'authenticated', 'aal', 'aal1')::text END, true) $$;
CREATE FUNCTION pg_temp.read(n int, p_post int, p_page int DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.become(n);
  IF n IS NULL THEN SET LOCAL ROLE service_role; ELSE SET LOCAL ROLE authenticated; END IF;
  r := public.read_reader_comments(('e7080000-0000-4000-8000-' || lpad(p_post::text, 12, '0'))::uuid, p_page);
  RESET ROLE;
  RETURN r;
END $$;
CREATE FUNCTION pg_temp.post(n int, p_comment int, p_post int, p_body text DEFAULT 'Hello') RETURNS text LANGUAGE plpgsql AS $$
DECLARE r text;
BEGIN
  PERFORM pg_temp.become(n);
  SET LOCAL ROLE authenticated;
  r := public.post_reader_comment(('c7080000-0000-4000-8000-' || lpad(p_comment::text, 12, '0'))::uuid,
    ('e7080000-0000-4000-8000-' || lpad(p_post::text, 12, '0'))::uuid, p_body);
  RESET ROLE;
  RETURN r;
END $$;
CREATE FUNCTION pg_temp.remove(n int, p_comment int) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE r boolean;
BEGIN
  PERFORM pg_temp.become(n);
  SET LOCAL ROLE authenticated;
  r := public.delete_own_reader_comment(('c7080000-0000-4000-8000-' || lpad(p_comment::text, 12, '0'))::uuid);
  RESET ROLE;
  RETURN r;
END $$;
CREATE FUNCTION pg_temp.report(n int, p_comment int) RETURNS text LANGUAGE plpgsql AS $$
DECLARE r text;
BEGIN
  PERFORM pg_temp.become(n);
  SET LOCAL ROLE authenticated;
  r := public.report_reader_comment(('c7080000-0000-4000-8000-' || lpad(p_comment::text, 12, '0'))::uuid);
  RESET ROLE;
  RETURN r;
END $$;
-- The comments someone sees, as "number state" (and "mine"), by number.
CREATE FUNCTION pg_temp.sees(n int, p_post int) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(right(x->>'id', 2)::int || ' ' || (x->>'state') || CASE WHEN (x->>'mine')::boolean THEN ' mine' ELSE '' END, ', '
    ORDER BY right(x->>'id', 2)::int), '')
  FROM jsonb_array_elements(pg_temp.read(n, p_post)->'comments') x $$;
CREATE FUNCTION pg_temp.events(p_type text) RETURNS SETOF public.platform_events LANGUAGE sql AS $$
  SELECT * FROM public.platform_events WHERE event_type = p_type AND payload->>'content_id' LIKE 'e7080000-%' ORDER BY id $$;
-- Time passes for someone's rate limit.
CREATE FUNCTION pg_temp.wait(n int, p_time interval) RETURNS void LANGUAGE sql AS $$
  UPDATE public.reader_commenters SET recent_posts = ARRAY(SELECT t - p_time FROM unnest(recent_posts) t) WHERE user_id = pg_temp.u(n) $$;

-- Nothing opens by itself ---------------------------------------------------------
SELECT ok((SELECT bool_and(comments_enabled) FROM public.cms_content WHERE id = pg_temp.e(1)), 'the old switch is on for a post nobody chose anything for');
SELECT is(pg_temp.read(NULL, 1), '{"open": false, "viewer": null, "comments": [], "has_more": false}'::jsonb, 'which opens nothing');
SELECT is(pg_temp.read(1, 1)->'open', 'false'::jsonb, 'not for a reader either');
SELECT is(pg_temp.post(1, 1, 1), 'closed', 'and nobody can post there');
SELECT is((SELECT count(*)::int FROM public.reader_comment_posts), 0, 'no post comes with open comments');

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated, service_role;
SET LOCAL ROLE service_role;
SELECT is(public.set_reader_comments_open(pg_temp.e(n), true, pg_temp.u(9)), CASE n WHEN 4 THEN 'no_comments' ELSE 'done' END,
  CASE n WHEN 4 THEN 'a challenge has no comments' ELSE 'an admin opens post ' || n END) FROM generate_series(1, 4) n;
SELECT is(public.set_reader_comments_open(pg_temp.e(1), true, pg_temp.u(9)), 'done', 'opening twice is fine');
RESET ROLE;
-- Even with a row, a challenge stays without comments.
INSERT INTO public.reader_comment_posts (content_id) VALUES (pg_temp.e(4));

-- Posting ----------------------------------------------------------------------------
SELECT is(pg_temp.post(1, 1, 1, 'First!'), 'waiting', 'a first comment waits');
SELECT is(pg_temp.sees(1, 1), '1 waiting mine', 'its writer sees it, and that it waits');
SELECT is(pg_temp.sees(2, 1), '', 'another reader doesn''t');
SELECT is(pg_temp.sees(9, 1), '', 'nor does an admin, on the site');
SELECT is(pg_temp.sees(NULL, 1), '', 'nor does a visitor');
SELECT is(pg_temp.post(1, 1, 1, 'First!'), 'waiting', 'sending it again says the same');
SELECT is((SELECT count(*)::int FROM public.reader_comments), 1, 'and stores nothing more');
SELECT throws_ok($$SELECT pg_temp.post(1, 1, 1, 'Other text')$$, '23505', NULL, 'the same id with another text is refused');
SELECT throws_ok($$SELECT pg_temp.post(2, 1, 1, 'First!')$$, '23505', NULL, 'and someone else''s id too');
SELECT is(pg_temp.post(1, 2, 3), 'closed', 'a draft takes no comments, opened or not');
SELECT is(pg_temp.post(1, 2, 4), 'closed', 'nor does a challenge');
SELECT is(pg_temp.post(1, 2, 77), 'closed', 'nor does a post that doesn''t exist');
SELECT is(pg_temp.post(6, 2, 1), 'no_twitch', 'someone without Twitch has no name to post under');
SELECT is(pg_temp.post(9, 2, 1, 'By the team'), 'waiting', 'an admin''s first one waits like anyone''s');
DELETE FROM public.reader_comments WHERE id = pg_temp.c(2);

-- One message per queue ---------------------------------------------------------------
SELECT is((SELECT count(*)::int FROM pg_temp.events('content.reader_comment_waiting')), 1, 'the first one that waits sends one message, the next none');
SELECT is((SELECT payload FROM pg_temp.events('content.reader_comment_waiting')) - 'mention_discord_ids', jsonb_build_object(
  'content_id', pg_temp.e(1), 'content_type', 'blog', 'title', 'Post 1', 'slug', 'sw708-post-1',
  'actor_twitch_username', NULL, 'actor_avatar_url', NULL
), 'about the post, without who wrote it or what');
SELECT is((SELECT actor_user_id FROM pg_temp.events('content.reader_comment_waiting')), NULL, 'and the row doesn''t say who either');

-- What everyone gets to know ------------------------------------------------------------
UPDATE public.reader_comments SET status = 'visible', moderated_by = pg_temp.u(9), moderated_at = now() WHERE id = pg_temp.c(1);
SELECT is(
  (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(pg_temp.read(NULL, 1)->'comments'->0) k),
  ARRAY['body', 'id', 'mine', 'name', 'posted_at', 'state', 'team'], 'a comment has these fields and no others');
SELECT is((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(pg_temp.read(2, 1)) k), ARRAY['comments', 'has_more', 'open', 'viewer'], 'a page has these');
SELECT ok(pg_temp.read(2, 1)::text !~ ('sw708-1@|' || pg_temp.u(1) || '|' || pg_temp.u(9) || '|9708000001'), 'no email, account id, Twitch id or who approved it');
SELECT is(pg_temp.read(NULL, 1)->'viewer', 'null'::jsonb, 'a visitor is nobody');
SELECT is(pg_temp.read(2, 1)->'viewer', '{"name": "sw708_2", "blocked": false}'::jsonb, 'a reader is told their own name');
SELECT is(pg_temp.read(6, 1)->'viewer', '{"name": null, "blocked": false}'::jsonb, 'or that they have none');
UPDATE public.users SET name = 'sw708-1@example.test' WHERE id = pg_temp.u(1);
SELECT is(pg_temp.read(NULL, 1)->'comments'->0->>'name', 'sw708_1', 'the name comes from Twitch, never from the account');

-- Names --------------------------------------------------------------------------------------
UPDATE public.integrations_twitch SET twitch_username = E'Stream\u200BWizard\u202E' WHERE user_id = pg_temp.u(1);
SELECT is(pg_temp.read(NULL, 1)->'comments'->0->>'name', 'StreamWizard', 'hidden characters are dropped from a name');
SELECT is(pg_temp.read(NULL, 1)->'comments'->0->'team', 'false'::jsonb, 'calling yourself after us doesn''t make you one of us');
INSERT INTO public.reader_comments (id, content_id, user_id, body, status) VALUES (pg_temp.c(2), pg_temp.e(2), pg_temp.u(9), 'Hi from us', 'visible');
SELECT is(pg_temp.read(NULL, 2)->'comments'->0->'team', 'true'::jsonb, 'being an admin does');

-- Tables ----------------------------------------------------------------------------------------
SELECT ok(NOT has_any_column_privilege(r, t, 'SELECT, INSERT, UPDATE, REFERENCES') AND NOT has_table_privilege(r, t, 'DELETE, TRUNCATE, TRIGGER'), r || ' has nothing on ' || t)
FROM unnest(ARRAY['anon', 'authenticated']) r,
  unnest(ARRAY['public.reader_comment_posts', 'public.reader_commenters', 'public.reader_comments', 'public.reader_comment_reports']) t;
SELECT is_empty($$
  SELECT p.oid::regprocedure FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace AND p.proname ~ 'reader_comment|blocked_reader|reader_blocked'
    AND has_function_privilege('anon', p.oid, 'EXECUTE')$$, 'a visitor can call none of the functions');
SELECT set_eq($$
  SELECT p.proname::text FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace AND p.proname ~ 'reader_comment|blocked_reader|reader_blocked'
    AND has_function_privilege('authenticated', p.oid, 'EXECUTE')$$,
  ARRAY['read_reader_comments', 'post_reader_comment', 'delete_own_reader_comment', 'report_reader_comment'], 'a signed-in user only the four for readers');

-- Deleting your own -----------------------------------------------------------------------------------
SELECT is(pg_temp.remove(2, 1), false, 'another reader can''t delete it');
SELECT is(pg_temp.remove(9, 1), false, 'nor can an admin, on the site');
SELECT is(pg_temp.sees(NULL, 1), '1 visible', 'it is still there');
SELECT is(pg_temp.remove(1, 1), true, 'its writer can');
SELECT is(pg_temp.remove(1, 1), false, 'once');
SELECT is(pg_temp.sees(1, 1), '', 'and it is gone');

-- Limits ---------------------------------------------------------------------------------------------------
SELECT is(pg_temp.post(2, 10 + n, 1), 'waiting', 'waiting comment ' || n) FROM generate_series(1, 3) n;
SELECT is(pg_temp.post(2, 14, 1), 'too_many_waiting', 'a fourth has to wait for an answer first');
SELECT is(pg_temp.post(2, 14, 2), 'too_many_waiting', 'under another post too');
SET LOCAL ROLE service_role;
SELECT is(public.set_reader_comments_open(pg_temp.e(1), false, pg_temp.u(9)), 'done', 'an admin turns the comments of the first post off');
RESET ROLE;
SELECT is(pg_temp.post(2, 18, 2), 'waiting', 'what waits under a post that takes no comments doesn''t count');
SET LOCAL ROLE service_role;
SELECT is(public.set_reader_comments_open(pg_temp.e(1), true, pg_temp.u(9)), 'done', 'the admin turns them on again');
RESET ROLE;
SELECT is(pg_temp.post(2, 19, 2), 'too_many_waiting', 'and all four count again');
-- Back to three that wait, for what follows.
DELETE FROM public.reader_comments WHERE id = pg_temp.c(18);
UPDATE public.reader_commenters SET recent_posts = recent_posts[1:3] WHERE user_id = pg_temp.u(2);
UPDATE public.reader_commenters SET trusted_at = now() WHERE user_id = pg_temp.u(2);
SELECT is(pg_temp.post(2, 14, 1) || pg_temp.post(2, 15, 1), 'visiblevisible', 'someone we know posts five in ten minutes');
SELECT is(pg_temp.post(2, 16, 1), 'too_fast', 'and no sixth');
SELECT is(pg_temp.remove(2, 15), true, 'deleting one');
SELECT is(pg_temp.post(2, 16, 1), 'too_fast', 'doesn''t make room for another');
SELECT pg_temp.wait(2, '10 minutes');
SELECT is(pg_temp.post(2, 16, 1), 'visible', 'after ten minutes they can again');
UPDATE public.reader_commenters SET recent_posts = ARRAY(SELECT now() - interval '23 hours' FROM generate_series(1, 20)) WHERE user_id = pg_temp.u(2);
SELECT is(pg_temp.post(2, 17, 1), 'too_fast', 'twenty in a day is the most');
SELECT pg_temp.wait(2, '1 hour');
SELECT is(pg_temp.post(2, 17, 1), 'visible', 'the next day it isn''t');

-- Order -----------------------------------------------------------------------------------------------------
UPDATE public.reader_comments SET created_at = now() - interval '1 hour' WHERE id = pg_temp.c(14);
UPDATE public.reader_comments SET created_at = now() - interval '1 minute' WHERE id = pg_temp.c(17);
SELECT is((SELECT string_agg(right(x->>'id', 2), ' ' ORDER BY o) FROM jsonb_array_elements(pg_temp.read(NULL, 1)->'comments') WITH ORDINALITY AS a(x, o)),
  '16 17 14', 'the newest is first');

SELECT * FROM finish();
ROLLBACK;
