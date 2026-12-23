-- Going on or off the site queues a cache refresh. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(24);

INSERT INTO cms_authors (id, slug, name) VALUES ('b7500000-0000-4000-8000-000000000001', 'pgtap-refresh', 'Author');
INSERT INTO cms_content (id, type, title, slug, status, publish_at) VALUES
  ('e7500000-0000-4000-8000-000000000001', 'blog', 'One', 'pgtap-one', 'draft', NULL),
  ('e7500000-0000-4000-8000-000000000002', 'guide', 'Due', 'pgtap-due', 'scheduled', now() - interval '1 minute'),
  ('e7500000-0000-4000-8000-000000000003', 'blog', 'No author', 'pgtap-no-author', 'scheduled', now() - interval '1 minute');
INSERT INTO cms_content_authors (content_id, author_id) VALUES
  ('e7500000-0000-4000-8000-000000000001', 'b7500000-0000-4000-8000-000000000001'),
  ('e7500000-0000-4000-8000-000000000002', 'b7500000-0000-4000-8000-000000000001');
DELETE FROM cms_revalidate_queue;

CREATE FUNCTION pg_temp.queued() RETURNS integer LANGUAGE sql AS 'SELECT count(*)::int FROM cms_revalidate_queue';
CREATE TEMP TABLE r (step text, v jsonb);

-- Publish ------------------------------------------------------------------------
INSERT INTO r SELECT 'publish', cms_publish('e7500000-0000-4000-8000-000000000001', NULL, NULL);
SELECT is(pg_temp.queued(), 1, 'publishing leaves one row');
SELECT is(
  (SELECT q.id FROM cms_revalidate_queue q), (SELECT (v->>'refresh_id')::bigint FROM r WHERE step = 'publish'),
  'the caller gets its id');
SELECT is((SELECT q.before FROM cms_revalidate_queue q), NULL, 'the post was not on the site before');
SELECT is((SELECT q.after FROM cms_revalidate_queue q), jsonb_build_object(
  'id', 'e7500000-0000-4000-8000-000000000001', 'type', 'blog', 'slug', 'pgtap-one',
  'category_ids', '[]'::jsonb, 'tag_ids', '[]'::jsonb, 'author_ids', jsonb_build_array('b7500000-0000-4000-8000-000000000001'),
  'noindex', false
), 'and this is what it looks like now');
SELECT is((SELECT row(mode, tags, attempts)::text FROM cms_revalidate_queue), '(immediate,{},0)', 'without tag names');
SELECT is((SELECT next_attempt_at FROM cms_revalidate_queue), now() + interval '30 seconds', 'due in 30 seconds');
SELECT is_empty('SELECT * FROM cms_claim_revalidations(10, 60)', 'so the retry job leaves it to the caller first');
UPDATE cms_revalidate_queue SET next_attempt_at = now();
SELECT is((SELECT c.after->>'slug' FROM cms_claim_revalidations(10, 60) c), 'pgtap-one', 'and picks it up once it is due');

-- Update with a new slug, unpublish, trash ---------------------------------------
UPDATE cms_content SET slug = 'pgtap-moved' WHERE id = 'e7500000-0000-4000-8000-000000000001';
INSERT INTO r SELECT 'update', cms_publish('e7500000-0000-4000-8000-000000000001', NULL, NULL);
SELECT is(
  (SELECT concat_ws(' ', q.before->>'slug', q.after->>'slug') FROM cms_revalidate_queue q
    WHERE q.id = (SELECT (v->>'refresh_id')::bigint FROM r WHERE step = 'update')),
  'pgtap-one pgtap-moved', 'an update has both addresses');
INSERT INTO r SELECT 'unpublish', cms_unpublish('e7500000-0000-4000-8000-000000000001', NULL, NULL, 'draft');
SELECT is(
  (SELECT concat_ws(' ', q.before->>'slug', q.after IS NULL) FROM cms_revalidate_queue q
    WHERE q.id = (SELECT (v->>'refresh_id')::bigint FROM r WHERE step = 'unpublish')),
  'pgtap-moved t', 'unpublishing leaves a row');
SELECT is(pg_temp.queued(), 3, 'every change has its own row');

SELECT cms_publish('e7500000-0000-4000-8000-000000000001', NULL, NULL);
INSERT INTO r SELECT 'trash', cms_trash('e7500000-0000-4000-8000-000000000001', NULL, NULL);
SELECT is(
  (SELECT concat_ws(' ', q.before->>'slug', q.after IS NULL) FROM cms_revalidate_queue q
    WHERE q.id = (SELECT (v->>'refresh_id')::bigint FROM r WHERE step = 'trash')),
  'pgtap-moved t', 'trashing a live post does too');

-- Marked noindex, and what the queue says about it ----------------------------------
CREATE FUNCTION pg_temp.marks(p_step text) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ', coalesce(q.before->>'noindex', '-'), coalesce(q.after->>'noindex', '-'))
  FROM cms_revalidate_queue q WHERE q.id = (SELECT (v->>'refresh_id')::bigint FROM r WHERE step = p_step)
$$;
UPDATE cms_content SET deleted_at = NULL WHERE id = 'e7500000-0000-4000-8000-000000000001';
SELECT cms_publish('e7500000-0000-4000-8000-000000000001', NULL, NULL);
UPDATE cms_content SET noindex = true WHERE id = 'e7500000-0000-4000-8000-000000000001';
INSERT INTO r SELECT 'mark', cms_publish('e7500000-0000-4000-8000-000000000001', NULL, NULL);
SELECT is(pg_temp.marks('mark'), 'false true', 'an update that hides a post says so on both sides');
SELECT is((SELECT v->'after'->'noindex' FROM r WHERE step = 'mark'), 'true'::jsonb, 'and to the caller');
-- The draft can say something else than the live post, which is the one that counts.
UPDATE cms_content SET noindex = false WHERE id = 'e7500000-0000-4000-8000-000000000001';
INSERT INTO r SELECT 'unpublish-marked', cms_unpublish('e7500000-0000-4000-8000-000000000001', NULL, NULL, 'draft');
SELECT is(pg_temp.marks('unpublish-marked'), 'true -', 'unpublishing keeps the mark of the live post');
UPDATE cms_content SET noindex = true WHERE id = 'e7500000-0000-4000-8000-000000000001';
SELECT cms_publish('e7500000-0000-4000-8000-000000000001', NULL, NULL);
UPDATE cms_content SET noindex = false WHERE id = 'e7500000-0000-4000-8000-000000000001';
INSERT INTO r SELECT 'trash-marked', cms_trash('e7500000-0000-4000-8000-000000000001', NULL, NULL);
SELECT is(pg_temp.marks('trash-marked'), 'true -', 'and so does the trash');

-- No change on the site, no row ----------------------------------------------------
DELETE FROM cms_revalidate_queue;
UPDATE cms_content SET deleted_at = NULL WHERE id = 'e7500000-0000-4000-8000-000000000001';
SELECT is(cms_trash('e7500000-0000-4000-8000-000000000001', NULL, NULL)->'refresh_id', 'null'::jsonb, 'trashing a draft has nothing to refresh');
SELECT is(pg_temp.queued(), 0, 'and leaves no row');
UPDATE cms_content SET deleted_at = NULL WHERE id = 'e7500000-0000-4000-8000-000000000001';
DO $$
BEGIN
  PERFORM cms_publish('e7500000-0000-4000-8000-000000000001', NULL, NULL);
  RAISE EXCEPTION 'roll back';
EXCEPTION WHEN raise_exception THEN NULL;
END;
$$;
SELECT is(pg_temp.queued(), 0, 'a publish that is rolled back leaves no row');

-- The scheduler's two steps in one go, as when the checks rest-api runs in
-- between pass.
CREATE FUNCTION pg_temp.run_scheduler(p_limit integer DEFAULT 20)
RETURNS TABLE (content_id uuid, scheduled_by uuid, ok boolean, result jsonb, error text, detail text, retry_at timestamptz)
LANGUAGE plpgsql AS $$
DECLARE
  due record;
BEGIN
  FOR due IN SELECT d.content_id AS id, d.lock_version AS version FROM public.cms_due_scheduled(p_limit) d LOOP
    RETURN QUERY SELECT * FROM public.cms_finish_scheduled(due.id, due.version, 'passed');
  END LOOP;
END;
$$;

-- The scheduler ----------------------------------------------------------------------
CREATE TEMP TABLE claimed AS SELECT * FROM pg_temp.run_scheduler(10);
SELECT is(
  (SELECT q.after->>'slug' FROM cms_revalidate_queue q
    WHERE q.id = (SELECT (result->>'refresh_id')::bigint FROM claimed WHERE ok)),
  'pgtap-due', 'a scheduled post that goes live leaves a row');
SELECT is(pg_temp.queued(), 1, 'one that can''t go live doesn''t');

-- What the queue takes ------------------------------------------------------------------
SELECT throws_ok($$INSERT INTO cms_revalidate_queue (tags) VALUES ('{}')$$, '23514', NULL, 'a row needs tags or a footprint');
SELECT lives_ok($$INSERT INTO cms_revalidate_queue (tags) VALUES (ARRAY['cms:taxonomy'])$$, 'tags alone still work');
SELECT is(has_function_privilege('authenticated', 'cms_queue_refresh(jsonb, jsonb)', 'execute'), false, 'signed-in users can''t queue');

SELECT * FROM finish();
ROLLBACK;
