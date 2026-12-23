-- Comments on a draft and its review state. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(47);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('a7000000-0000-4000-8000-000000000001', 'cms-comments-1@example.com', '{"provider":"email"}', '{}'),
  ('a7000000-0000-4000-8000-000000000002', 'cms-comments-2@example.com', '{"provider":"email"}', '{}'),
  ('a7000000-0000-4000-8000-000000000003', 'cms-comments-3@example.com', '{"provider":"email"}', '{}');
INSERT INTO cms_authors (id, slug, name) VALUES ('b7000000-0000-4000-8000-000000000001', 'comments-author', 'Author');
INSERT INTO cms_content (id, type, title, slug, body_text) VALUES
  ('e7000000-0000-4000-8000-000000000001', 'blog', 'Threads', 'threads', 'words'),
  ('e7000000-0000-4000-8000-000000000002', 'blog', 'Another post', 'another-post', 'words'),
  ('e7000000-0000-4000-8000-000000000003', 'blog', 'Busy post', 'busy-post', 'words');
INSERT INTO cms_content_authors (content_id, author_id) VALUES
  ('e7000000-0000-4000-8000-000000000001', 'b7000000-0000-4000-8000-000000000001');

-- Comment n on post 1, by admin p_writer, as a reply to comment p_parent.
CREATE FUNCTION pg_temp.c(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('c7000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.u(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('a7000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.e(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('e7000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.write(n int, p_writer int, p_parent int DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO cms_comments (id, content_id, parent_id, body, created_by, created_at)
  VALUES (pg_temp.c(n), pg_temp.e(1), pg_temp.c(p_parent), 'Comment ' || n, pg_temp.u(p_writer), now() + n * interval '1 minute') $$;
CREATE FUNCTION pg_temp.remove(n int, p_actor int) RETURNS text LANGUAGE sql AS $$
  SELECT cms_delete_comment(pg_temp.e(1), pg_temp.c(n), pg_temp.u(p_actor)) $$;
CREATE FUNCTION pg_temp.left_over() RETURNS text[] LANGUAGE sql AS $$
  SELECT coalesce(array_agg(coalesce(nullif(body, ''), '(empty)') ORDER BY id), '{}') FROM cms_comments WHERE content_id = pg_temp.e(1) $$;

-- Deleting a comment with replies --------------------------------------------
SELECT pg_temp.write(1, 1), pg_temp.write(2, 2, 1), pg_temp.write(3, 1, 1);

SELECT is(pg_temp.remove(1, 2), 'not_yours', 'an admin can''t delete someone else''s comment');
SELECT is(pg_temp.remove(1, NULL), 'not_yours', 'nor can nobody in particular');
SELECT is(cms_delete_comment(pg_temp.e(2), pg_temp.c(1), pg_temp.u(1)), 'gone', 'a comment is only found on its own post');
SELECT is(pg_temp.left_over(), ARRAY['Comment 1', 'Comment 2', 'Comment 3'], 'refusals change nothing');

SELECT is(pg_temp.remove(1, 1), 'emptied', 'the writer deletes the comment that started a thread');
SELECT is(pg_temp.left_over(), ARRAY['(empty)', 'Comment 2', 'Comment 3'], 'its text is gone, everyone''s replies stay');
SELECT isnt((SELECT deleted_at FROM cms_comments WHERE id = pg_temp.c(1)), NULL, 'and it is marked as deleted');
SELECT is(pg_temp.remove(1, 1), 'gone', 'a deleted comment can''t be deleted again');

SELECT is(pg_temp.remove(3, 1), 'deleted', 'a reply is really deleted');
SELECT is(pg_temp.left_over(), ARRAY['(empty)', 'Comment 2'], 'the placeholder stays while there is a reply');
SELECT is(pg_temp.remove(2, 2), 'deleted', 'the last reply goes');
SELECT is(pg_temp.left_over(), '{}'::text[], 'and takes the placeholder with it');

-- Without replies -------------------------------------------------------------
SELECT pg_temp.write(4, 1), pg_temp.write(5, 2, 4);
SELECT is(pg_temp.remove(5, 2), 'deleted', 'a reply can be deleted on its own');
SELECT is(pg_temp.left_over(), ARRAY['Comment 4'], 'the comment it replied to stays');
SELECT is(pg_temp.remove(4, 1), 'deleted', 'a comment without replies is really deleted');
SELECT is(pg_temp.left_over(), '{}'::text[], 'nothing is left of it');

-- A writer whose account is gone ------------------------------------------------
SELECT pg_temp.write(6, 3), pg_temp.write(7, 3, 6), pg_temp.write(8, 2, 6);
DELETE FROM auth.users WHERE id = pg_temp.u(3);
SELECT is(pg_temp.remove(7, 1), 'deleted', 'any admin can delete a reply from a deleted account');
SELECT is(pg_temp.remove(6, 1), 'emptied', 'and a comment, which still keeps its replies');
SELECT is(pg_temp.remove(8, 1), 'not_yours', 'but not the reply of someone who is still here');
SELECT is(pg_temp.left_over(), ARRAY['(empty)', 'Comment 8'], 'only the deleted account''s words are gone');

-- The table itself ---------------------------------------------------------------
SELECT pg_temp.write(9, 1), pg_temp.write(10, 2, 9);
SELECT throws_ok($$DELETE FROM cms_comments WHERE id = pg_temp.c(9)$$, '23503', NULL, 'a plain delete can''t take replies along');
SELECT throws_ok($$UPDATE cms_comments SET body = '' WHERE id = pg_temp.c(9)$$, '23514', NULL, 'a comment that isn''t deleted has text');
SELECT throws_ok($$UPDATE cms_comments SET deleted_at = now() WHERE id = pg_temp.c(9)$$, '23514', NULL, 'a deleted one keeps none');
INSERT INTO cms_comments (id, content_id, body) VALUES (pg_temp.c(11), pg_temp.e(2), 'On the other post');
SELECT throws_ok($$INSERT INTO cms_comments (id, content_id, parent_id, body) VALUES (pg_temp.c(12), pg_temp.e(1), pg_temp.c(11), 'Reply')$$,
  '23503', NULL, 'a reply is on the post of the comment it answers');
SELECT throws_ok($$SELECT cms_add_comment(pg_temp.c(12), pg_temp.e(1), pg_temp.u(1), 'Reply', p_parent_id => pg_temp.c(11))$$,
  '23503', NULL, 'also when the editor adds it');
SELECT throws_ok($$UPDATE cms_comments SET content_id = pg_temp.e(2) WHERE id = pg_temp.c(10)$$, '23503', NULL, 'and can''t move to another post without it');
SELECT lives_ok($$SELECT cms_add_comment(pg_temp.c(12), pg_temp.e(1), pg_temp.u(1), 'Reply', p_parent_id => pg_temp.c(9))$$, 'a reply on the same post is added as before');
DELETE FROM cms_comments WHERE id = pg_temp.c(11);
SELECT lives_ok($$DELETE FROM cms_content WHERE id = pg_temp.e(1)$$, 'deleting a post still works');
SELECT is(pg_temp.left_over(), '{}'::text[], 'and takes all its comments');

-- Listing -------------------------------------------------------------------------
INSERT INTO cms_comments (id, content_id, parent_id, body, created_at) VALUES
  (pg_temp.c(100), pg_temp.e(3), NULL, 'Old thread', now() - interval '9 days'),
  (pg_temp.c(101), pg_temp.e(3), NULL, 'Old and quiet', now() - interval '8 days'),
  (pg_temp.c(102), pg_temp.e(3), NULL, 'Newer', now() - interval '2 days'),
  (pg_temp.c(103), pg_temp.e(3), pg_temp.c(100), 'New reply', now() - interval '1 day'),
  (pg_temp.c(104), pg_temp.e(2), NULL, 'Another post''s comment', now());
SELECT results_eq(
  'SELECT body FROM cms_list_comments(pg_temp.e(3))',
  ARRAY['New reply', 'Newer', 'Old and quiet', 'Old thread'], 'a post''s own comments, newest first');
SELECT results_eq(
  'SELECT body FROM cms_list_comments(pg_temp.e(3), 2)',
  ARRAY['New reply', 'Newer', 'Old thread'], 'over the limit the oldest go, but a reply keeps its thread');
INSERT INTO cms_comments (content_id, body, created_at)
  SELECT pg_temp.e(3), 'Bulk ' || n, now() + n * interval '1 second' FROM generate_series(1, 600) n;
SELECT is((SELECT count(*)::int FROM cms_list_comments(pg_temp.e(3))), 500, 'at most 500');
SELECT is((SELECT body FROM cms_list_comments(pg_temp.e(3)) LIMIT 1), 'Bulk 600', 'and the newest is one of them');

-- Review --------------------------------------------------------------------------
INSERT INTO cms_content (id, type, title, slug, body_text, updated_at) VALUES
  (pg_temp.e(4), 'blog', 'Reviewed', 'reviewed', 'words', now() - interval '1 day');
INSERT INTO cms_content_authors (content_id, author_id) VALUES (pg_temp.e(4), 'b7000000-0000-4000-8000-000000000001');
CREATE FUNCTION pg_temp.review(n int) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ', review_state, reviewed_by, CASE WHEN reviewed_at = updated_at THEN 'at updated_at' END)
  FROM cms_content WHERE id = pg_temp.e(n) $$;

SELECT is(cms_set_review_state(pg_temp.e(4), 'approved', pg_temp.u(1)), true, 'a review can be set');
SELECT is(pg_temp.review(4), 'approved ' || pg_temp.u(1) || ' at updated_at', 'with who and when, no newer change after it');
SELECT is(cms_set_review_state(pg_temp.e(4), 'requested', pg_temp.u(2)), true, 'asking for a read');
SELECT is(pg_temp.review(4), 'requested', 'is not a review, so it has no reviewer');
SELECT is(cms_set_review_state(pg_temp.e(4), 'changes', pg_temp.u(2)), true, 'asking for changes');
SELECT is(pg_temp.review(4), 'changes ' || pg_temp.u(2) || ' at updated_at', 'is one');
SELECT is((cms_content_snapshot(pg_temp.e(4)) ?| ARRAY['review_state', 'reviewed_by', 'reviewed_at']), false, 'a version doesn''t hold the review');

-- Publishing ends it, the first time and on an update.
SELECT cms_publish(pg_temp.e(4), pg_temp.u(1), NULL, false);
SELECT is(pg_temp.review(4), 'none', 'publishing ends the review');
SELECT cms_set_review_state(pg_temp.e(4), 'approved', pg_temp.u(1));
UPDATE cms_content_published SET tag_ids = '{}' WHERE content_id = pg_temp.e(4);
SELECT is(pg_temp.review(4), 'approved ' || pg_temp.u(1) || ' at updated_at', 'other changes to the live copy don''t');
SELECT cms_publish(pg_temp.e(4), pg_temp.u(1), NULL, true);
SELECT is(pg_temp.review(4), 'none', 'a small update ends it too');

SELECT cms_trash(pg_temp.e(4), pg_temp.u(1), NULL);
SELECT is(cms_set_review_state(pg_temp.e(4), 'approved', pg_temp.u(1)), false, 'a post in the trash has no review to set');

-- Access --------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT public.cms_delete_comment(gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$$, '42501', NULL, 'signed-in users can''t delete comments');
SELECT throws_ok($$SELECT * FROM public.cms_list_comments(gen_random_uuid())$$, '42501', NULL, 'or read them');
SELECT throws_ok($$SELECT public.cms_set_review_state(gen_random_uuid(), 'approved', gen_random_uuid())$$, '42501', NULL, 'or review a post');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
