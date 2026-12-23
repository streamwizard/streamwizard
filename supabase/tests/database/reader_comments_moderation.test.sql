-- What an admin decides about reader comments (SW-708), and what follows from
-- it for the site: approving, hiding, deleting, blocking and reports, posts that
-- leave the site, banned and deleted accounts.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(115);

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

-- An admin's decision, through web-admin's service role, about the comment that
-- was posted at p_posted_at.
CREATE FUNCTION pg_temp.moderate_seen(p_comment int, p_action text, p_expected text, p_posted_at timestamptz) RETURNS text LANGUAGE plpgsql AS $$
DECLARE r text;
BEGIN
  PERFORM pg_temp.become(NULL);
  SET LOCAL ROLE service_role;
  r := public.moderate_reader_comment(('c7080000-0000-4000-8000-' || lpad(p_comment::text, 12, '0'))::uuid, p_action, p_expected,
    p_posted_at, 'a7080000-0000-4000-8000-000000000009');
  RESET ROLE;
  RETURN r;
END $$;
-- The same from a page loaded just now: it has the comment as it is.
CREATE FUNCTION pg_temp.moderate(p_comment int, p_action text, p_expected text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.moderate_seen(p_comment, p_action, p_expected, (SELECT created_at FROM public.reader_comments WHERE id = pg_temp.c(p_comment))) $$;
CREATE FUNCTION pg_temp.block(n int, p_blocked boolean) RETURNS boolean LANGUAGE sql AS $$
  SELECT public.set_reader_blocked(pg_temp.u(n), p_blocked, pg_temp.u(9)) $$;
CREATE FUNCTION pg_temp.review(p_view text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(right(id::text, 2)::int || CASE WHEN open_reports > 0 THEN ' reports ' || open_reports ELSE '' END, ', ' ORDER BY o), '')
  FROM public.list_reader_comments_for_review(p_view) WITH ORDINALITY AS a(id, body, status, posted_at, user_id, name, content_id, content_type, title, live_slug, open_reports, o) $$;
CREATE FUNCTION pg_temp.counts() RETURNS text LANGUAGE sql AS $$
  SELECT waiting || ' waiting, ' || reported || ' reported' FROM public.count_reader_comments_to_review() $$;

SELECT public.set_reader_comments_open(pg_temp.e(n), true, pg_temp.u(9)) FROM unnest(ARRAY[1, 2]) n;

-- Approving ------------------------------------------------------------------------
SELECT is(pg_temp.post(1, 1, 1) || ' ' || pg_temp.post(1, 2, 2), 'waiting waiting', 'both comments sent before an approval wait');
SELECT is(pg_temp.review('waiting') || ' / ' || pg_temp.counts(), '1, 2 / 2 waiting, 0 reported', 'both ask for an admin');
SELECT is(pg_temp.moderate(1, 'approve', 'waiting'), 'done', 'an admin approves one');
SELECT is(pg_temp.sees(NULL, 1), '1 visible', 'it shows');
SELECT is((SELECT moderated_by FROM public.reader_comments WHERE id = pg_temp.c(1)), pg_temp.u(9), 'the admin who did it is kept');
SELECT is(pg_temp.sees(NULL, 2), '', 'the other still waits: nobody read it yet');
SELECT is(pg_temp.post(1, 3, 1), 'visible', 'from now on their comments show right away');
SELECT is(pg_temp.post(2, 4, 1), 'waiting', 'someone else''s don''t');
SELECT is(pg_temp.moderate(1, 'hide', 'waiting'), 'changed', 'an admin with an old page changes nothing');
SELECT is(pg_temp.moderate(1, 'approve', NULL), 'changed', 'nor does one who doesn''t say what they saw');
SELECT is(pg_temp.sees(NULL, 1), '1 visible, 3 visible', 'it still shows');
SELECT is(pg_temp.moderate(77, 'approve', 'waiting'), 'gone', 'a comment that is gone can''t be approved');
SELECT throws_ok($$SELECT pg_temp.moderate(1, 'edit', 'visible')$$, '22023', NULL, 'there is nothing else an admin can do to it');
SELECT throws_ok($$SELECT pg_temp.moderate(1, NULL, 'visible')$$, '22023', NULL, 'or nothing at all');

-- Hiding and deleting undo it ----------------------------------------------------------
SELECT is(pg_temp.moderate(1, 'hide', 'visible') || ' ' || pg_temp.sees(NULL, 1), 'done 3 visible', 'a hidden comment leaves the site');
SELECT is(pg_temp.sees(1, 1), '1 hidden mine, 3 visible mine', 'its writer can see that it was hidden');
SELECT is(pg_temp.sees(2, 1), '3 visible, 4 waiting mine', 'someone else can''t');
SELECT is(pg_temp.post(1, 5, 1), 'waiting', 'their next one waits again');
SELECT is(pg_temp.moderate(1, 'approve', 'hidden') || ' ' || pg_temp.post(1, 6, 1), 'done visible', 'showing it again brings that back');
DELETE FROM public.reader_comments WHERE id IN (pg_temp.c(2), pg_temp.c(3), pg_temp.c(5), pg_temp.c(6));
SELECT is(pg_temp.moderate(1, 'delete', 'visible'), 'done', 'an admin deletes their only approved comment');
SELECT is((SELECT count(*)::int FROM public.reader_comments WHERE user_id = pg_temp.u(1)), 0, 'nothing of it is kept');
SELECT pg_temp.wait(1, '1 day');
SELECT is(pg_temp.post(1, 7, 1), 'waiting', 'and their next one waits');
SELECT is(pg_temp.moderate(7, 'approve', 'waiting') || ' ' || pg_temp.remove(1, 7) || ' ' || pg_temp.post(1, 8, 1), 'done true visible',
  'who deletes their own approved comment is still known');
SELECT is(pg_temp.remove(1, 8), true, 'done with that one');

-- Decided under a lock on the person ---------------------------------------------------------
-- A row this transaction locked and didn't change has this transaction in xmax.
CREATE FUNCTION pg_temp.locked(n int) RETURNS boolean LANGUAGE sql AS $$
  SELECT xmax <> 0 FROM public.reader_commenters WHERE user_id = pg_temp.u(n) $$;
INSERT INTO public.reader_commenters (user_id) VALUES (pg_temp.u(3)), (pg_temp.u(4)), (pg_temp.u(5));
SELECT is(pg_temp.locked(3), false, 'nobody holds this person');
SELECT is(pg_temp.post(3, 9, 5), 'closed', 'posting');
SELECT is(pg_temp.locked(3), true, 'locks them, also when it is refused');
SELECT is(pg_temp.report(4, 77), 'gone', 'reporting');
SELECT is(pg_temp.locked(4), true, 'does too');
-- Storing a comment locks its writer for the foreign key; checked later, it doesn't.
ALTER TABLE public.reader_comments ALTER CONSTRAINT reader_comments_user_id_fkey DEFERRABLE INITIALLY DEFERRED;
INSERT INTO public.reader_comments (id, content_id, user_id, body, status) VALUES (pg_temp.c(9), pg_temp.e(1), pg_temp.u(5), 'Hi', 'waiting');
SELECT is(pg_temp.locked(5) || ' ' || pg_temp.moderate(9, 'approve', 'visible') || ' ' || pg_temp.locked(5), 'false changed true', 'so does an admin''s decision about them');
DELETE FROM public.reader_comments WHERE id = pg_temp.c(9);

-- Reports ------------------------------------------------------------------------------------------
SELECT is(pg_temp.moderate(4, 'approve', 'waiting') || ' ' || pg_temp.sees(NULL, 1), 'done 4 visible', 'a comment by reader 2');
SELECT is(pg_temp.report(2, 4), 'own', 'you can''t report your own');
SELECT is(pg_temp.report(3, 4), 'reported', 'someone else can');
SELECT is(pg_temp.report(3, 4) || ' ' || pg_temp.report(3, 4), 'reported reported', 'and hears the same every time');
SELECT is(pg_temp.review('reported') || ' / ' || pg_temp.counts(), '4 reports 1 / 0 waiting, 1 reported', 'but it counts once');
SELECT is(pg_temp.report(4, 4) || ' ' || pg_temp.review('reported'), 'reported 4 reports 2', 'another person''s counts too');
SELECT is((SELECT count(*)::int FROM pg_temp.events('content.reader_comment_reported')), 1, 'with one message for both');
SELECT ok((SELECT payload::text !~ 'sw708_[234]|Hello' AND actor_user_id IS NULL FROM pg_temp.events('content.reader_comment_reported')),
  'that says neither who reported it nor what it says');
SELECT is(pg_temp.sees(NULL, 1), '4 visible', 'a report hides nothing by itself');
SELECT ok(pg_temp.read(NULL, 1)::text !~ 'report' AND pg_temp.read(2, 1)::text !~ 'report', 'and neither its writer nor anyone else is told');
SELECT is(pg_temp.moderate(4, 'approve', 'visible') || ' / ' || pg_temp.counts(), 'done / 0 waiting, 0 reported', 'an admin keeps it');
SELECT is(pg_temp.report(3, 4) || ' / ' || pg_temp.counts(), 'reported / 0 waiting, 0 reported', 'the same person can''t bring it up again');
SELECT is(pg_temp.report(1, 4) || ' / ' || pg_temp.counts(), 'reported / 0 waiting, 1 reported', 'someone new can');
SELECT is((SELECT count(*)::int FROM pg_temp.events('content.reader_comment_reported')), 2, 'which is news again');
SELECT is(pg_temp.moderate(4, 'hide', 'visible') || ' / ' || pg_temp.counts(), 'done / 0 waiting, 0 reported', 'hiding it settles the report');
SELECT is(pg_temp.report(5, 4), 'gone', 'what isn''t showing can''t be reported');
SELECT is(pg_temp.moderate(4, 'approve', 'hidden'), 'done', 'back again');
UPDATE public.reader_comment_reports SET created_at = now() - interval '25 hours';
INSERT INTO public.reader_comments (id, content_id, user_id, body, status) SELECT pg_temp.c(100 + n), pg_temp.e(2), pg_temp.u(2), 'Hi', 'visible' FROM generate_series(1, 21) n;
SELECT is((SELECT string_agg(DISTINCT pg_temp.report(3, 100 + n), ',') FROM generate_series(1, 20) n), 'reported', 'twenty reports in a day');
SELECT is(pg_temp.report(3, 121), 'too_fast', 'is the most');
SELECT is(pg_temp.read(NULL, 2)->'has_more', 'true'::jsonb, 'a page says that there are more');
SELECT is(jsonb_array_length(pg_temp.read(NULL, 2)->'comments') || ' ' || jsonb_array_length(pg_temp.read(NULL, 2, 2)->'comments'), '20 1', 'twenty comments to a page');
SELECT is(pg_temp.read(NULL, 2, 2)->'has_more', 'false'::jsonb, 'and the last page is the last');
DELETE FROM public.reader_comments WHERE content_id = pg_temp.e(2);

-- Blocking -------------------------------------------------------------------------------------------------
SELECT is(pg_temp.post(2, 10, 1), 'visible', 'reader 2 has two comments up');
SELECT is(pg_temp.post(5, 11, 1), 'waiting', 'and reader 5 one that waits');
SELECT is(pg_temp.report(5, 4), 'reported', 'one is reported');
SELECT is(pg_temp.block(2, true) AND pg_temp.block(5, true), true, 'an admin blocks both');
SELECT is(pg_temp.sees(NULL, 1), '', 'their comments leave the site');
SELECT is(pg_temp.sees(2, 1), '4 hidden mine, 10 hidden mine', 'they see them as hidden');
SELECT is(pg_temp.read(2, 1)->'viewer'->'blocked', 'true'::jsonb, 'and are told');
SELECT is(pg_temp.post(2, 12, 1) || ' ' || pg_temp.report(2, 4), 'blocked blocked', 'they can''t post or report');
SELECT is(pg_temp.review('waiting') || pg_temp.review('visible') || pg_temp.review('reported') || ' / ' || pg_temp.counts(), ' / 0 waiting, 0 reported', 'nothing of theirs asks for an admin');
SELECT is(pg_temp.moderate(4, 'approve', 'visible'), 'blocked', 'or can be approved');
SELECT is((SELECT string_agg(name || ' ' || comments, ', ' ORDER BY name) FROM public.list_blocked_readers()), 'sw708_2 2, sw708_5 1', 'the list of blocked readers has them');
SELECT is(pg_temp.remove(2, 10), true, 'they can still delete their own');
SELECT is(pg_temp.post(4, 13, 1), 'waiting', 'someone else''s comment on the post');
SELECT is((SELECT count(*)::int FROM pg_temp.events('content.reader_comment_waiting') WHERE payload->>'content_id' = pg_temp.e(1)::text), 4,
  'still sends its message, although a blocked person''s waits');
SELECT is(pg_temp.block(2, false) AND pg_temp.block(5, false), true, 'the block is lifted');
SELECT is(pg_temp.sees(NULL, 1), '4 visible', 'what was up is back');
SELECT is(pg_temp.counts(), '2 waiting, 0 reported', 'and so is what waited, but the block settled the report');
SELECT is(pg_temp.post(2, 14, 1), 'waiting', 'their next one waits');
SELECT is(pg_temp.moderate(14, 'approve', 'waiting') || ' ' || pg_temp.block(2, false) || ' ' || pg_temp.post(2, 15, 1), 'done true visible', 'lifting a block that isn''t there changes nothing');
SELECT is(pg_temp.block(77, true), false, 'nobody to block');

-- Posts that leave the site -----------------------------------------------------------------------------------
DELETE FROM public.reader_comments WHERE id NOT IN (pg_temp.c(4), pg_temp.c(13));
SELECT is(pg_temp.sees(NULL, 1) || ' / ' || pg_temp.sees(4, 1), '4 visible / 4 visible, 13 waiting mine', 'one shows, one waits');
SELECT is(public.set_reader_comments_open(pg_temp.e(1), false, pg_temp.u(9)), 'done', 'an admin closes the comments');
SELECT is(pg_temp.sees(NULL, 1) || pg_temp.sees(4, 1), '', 'nobody sees any, not even their own');
SELECT is(pg_temp.post(2, 16, 1) || ' ' || pg_temp.report(3, 4), 'closed gone', 'or posts or reports one');
SELECT is((SELECT live_slug FROM public.list_reader_comments_for_review('visible')), NULL, 'the admin page has no link to it');
SELECT is(public.set_reader_comments_open(pg_temp.e(1), true, pg_temp.u(9)) || ' ' || pg_temp.sees(NULL, 1), 'done 4 visible', 'opening them brings them back');
SELECT is((SELECT live_slug FROM public.list_reader_comments_for_review('visible')), 'sw708-post-1', 'with a link');
SELECT cms_unpublish(pg_temp.e(1), pg_temp.u(9), NULL, 'draft');
SELECT is(pg_temp.read(4, 1)->>'open' || ' ' || pg_temp.post(2, 16, 1) || ' ' || pg_temp.report(3, 4), 'false closed gone', 'an unpublished post shows and takes nothing');
SELECT cms_publish(pg_temp.e(1), pg_temp.u(9), NULL, false);
SELECT is(pg_temp.sees(NULL, 1), '4 visible', 'published again, they are back');
SELECT cms_trash(pg_temp.e(1), pg_temp.u(9), NULL);
SELECT is(pg_temp.read(4, 1)->>'open' || ' ' || pg_temp.post(2, 16, 1), 'false closed', 'a post in the trash shows and takes nothing');
SELECT is(public.set_reader_comments_open(pg_temp.e(1), true, pg_temp.u(9)), 'gone', 'and can''t be opened');
SELECT is(pg_temp.remove(4, 13), true, 'you can always delete your own');

-- Accounts that end --------------------------------------------------------------------------------------------
INSERT INTO public.reader_comments (id, content_id, user_id, body, status) VALUES
  (pg_temp.c(20), pg_temp.e(2), pg_temp.u(3), 'By 3', 'visible'), (pg_temp.c(21), pg_temp.e(2), pg_temp.u(4), 'By 4', 'visible');
UPDATE auth.users SET banned_until = now() + interval '100 years' WHERE id = pg_temp.u(3);
SELECT is(pg_temp.sees(NULL, 2), '21 visible', 'a banned account''s comments are gone at once');
SELECT is(pg_temp.post(3, 22, 2) || ' ' || pg_temp.report(3, 21), 'signed_out signed_out', 'and a session it still has is worth nothing');
UPDATE auth.users SET banned_until = now() - interval '1 minute' WHERE id = pg_temp.u(3);
SELECT is(pg_temp.sees(NULL, 2), '20 visible, 21 visible', 'a ban that ended hides nothing');
SELECT is(pg_temp.report(3, 21) || ' ' || pg_temp.report(4, 20), 'reported reported', 'both can report again, or for the first time');
UPDATE public.reader_comments SET moderated_by = pg_temp.u(4) WHERE id = pg_temp.c(20);
SELECT public.delete_user_data('9708000004', 'requested');
SELECT is_empty($$SELECT 1 FROM public.reader_comments WHERE user_id = pg_temp.u(4)
  UNION ALL SELECT 1 FROM public.reader_commenters WHERE user_id = pg_temp.u(4)
  UNION ALL SELECT 1 FROM public.reader_comment_reports WHERE user_id = pg_temp.u(4)$$, 'deleting an account takes its comments, reports and limits along');
SELECT is(pg_temp.sees(NULL, 2), '20 visible', 'and nobody else''s, also not what they approved');
SELECT is(pg_temp.post(4, 23, 2), 'signed_out', 'a session it still has is worth nothing');
DELETE FROM public.cms_content WHERE id = pg_temp.e(2);
SELECT is((SELECT count(*)::int FROM public.reader_comments WHERE content_id = pg_temp.e(2)), 0, 'a post deleted for good takes its comments along');

-- The comment on the admin's screen ------------------------------------------------------------------------------
-- Post 5 is live and the only one left. Everyone starts over.
DELETE FROM public.reader_comments;
UPDATE public.reader_commenters SET trusted_at = NULL, blocked_at = NULL, blocked_by = NULL, recent_posts = '{}';
SELECT is(public.set_reader_comments_open(pg_temp.e(5), true, pg_temp.u(9)), 'done', 'an admin opens the last post');
SELECT is(pg_temp.post(1, 30, 5, 'Nice post'), 'waiting', 'a first comment waits');
-- A minute later an admin opens the list. Every call here is in one transaction,
-- so the clock stands still: the comment is moved back instead.
UPDATE public.reader_comments SET created_at = now() - interval '1 minute' WHERE id = pg_temp.c(30);
CREATE TEMP TABLE seen AS SELECT id, body, posted_at FROM public.list_reader_comments_for_review('waiting');
SELECT is((SELECT body FROM seen WHERE id = pg_temp.c(30)), 'Nice post', 'the admin reads it');
SELECT is(pg_temp.remove(1, 30) || ' ' || pg_temp.post(1, 30, 5, 'Something else'), 'true waiting',
  'its writer deletes it and posts another text under the same id');
SELECT is((SELECT string_agg(pg_temp.moderate_seen(30, a, 'waiting', (SELECT posted_at FROM seen WHERE id = pg_temp.c(30))), ' ' ORDER BY a)
  FROM unnest(ARRAY['approve', 'delete', 'hide']) a), 'gone gone gone', 'no decision about the first one reaches the second');
SELECT is((SELECT body || ' ' || status || ' ' || (moderated_by IS NULL) FROM public.reader_comments WHERE id = pg_temp.c(30)),
  'Something else waiting true', 'which still waits, as it was');
SELECT is(pg_temp.sees(NULL, 5), '', 'and isn''t on the site');
SELECT is((SELECT trusted_at FROM public.reader_commenters WHERE user_id = pg_temp.u(1)), NULL, 'its writer is as unknown as before');
SELECT is(pg_temp.moderate_seen(30, 'approve', 'waiting', NULL), 'gone', 'a decision that doesn''t say which comment it read changes nothing either');
SELECT is(pg_temp.moderate(30, 'approve', 'waiting') || ' ' || pg_temp.sees(NULL, 5), 'done 30 visible', 'the admin who read the second one approves it');
SELECT is(pg_temp.moderate_seen(30, 'hide', 'visible', (SELECT posted_at FROM seen WHERE id = pg_temp.c(30))) || ' ' || pg_temp.sees(NULL, 5),
  'gone 30 visible', 'and the old page still can''t touch it');
SELECT hasnt_function('public', 'moderate_reader_comment', ARRAY['uuid', 'text', 'text', 'uuid'], 'there is no way to decide without saying which comment');
SELECT ok(
  has_function_privilege('service_role', 'public.moderate_reader_comment(uuid, text, text, timestamptz, uuid)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.moderate_reader_comment(uuid, text, text, timestamptz, uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.moderate_reader_comment(uuid, text, text, timestamptz, uuid)', 'EXECUTE'),
  'and only web-admin''s server can decide');

-- Deleting your own comment while it is reported -------------------------------------------------------------
SELECT is(pg_temp.post(1, 31, 5), 'visible', 'reader 1 is known now: their comment shows right away');
SELECT is(pg_temp.report(2, 31) || ' / ' || pg_temp.counts(), 'reported / 0 waiting, 1 reported', 'someone reports it');
SELECT is(pg_temp.remove(1, 31) || ' / ' || pg_temp.counts(), 'true / 0 waiting, 0 reported', 'its writer deletes it before an admin read it, and the report goes with it');
SELECT is(pg_temp.post(1, 32, 5), 'waiting', 'so their next one waits for an admin');
SELECT is(pg_temp.moderate(32, 'approve', 'waiting') || ' ' || pg_temp.post(1, 33, 5), 'done visible', 'who approves it, and they are known again');
SELECT is(pg_temp.report(2, 33) || ' ' || pg_temp.moderate(33, 'approve', 'visible'), 'reported done', 'an admin keeps a comment that was reported');
SELECT pg_temp.wait(1, '1 day');
SELECT is(pg_temp.remove(1, 33) || ' ' || pg_temp.post(1, 34, 5), 'true visible', 'deleting that one costs its writer nothing');
SELECT is(pg_temp.report(2, 34) || ' ' || pg_temp.remove(3, 34) || ' ' || pg_temp.post(1, 35, 5), 'reported false visible',
  'nor does someone else trying to delete their reported comment');
-- Reader 6 wasn't locked by anything above.
INSERT INTO public.reader_commenters (user_id) VALUES (pg_temp.u(6));
SELECT is(pg_temp.locked(6) || ' ' || pg_temp.remove(6, 34) || ' ' || pg_temp.locked(6), 'false false true', 'deleting locks the person who asks, like posting');
SET LOCAL ROLE anon;
SELECT throws_ok($$SELECT public.delete_own_reader_comment(pg_temp.c(34))$$, '42501', NULL, 'a visitor still can''t call it');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
