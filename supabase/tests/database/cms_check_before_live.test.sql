-- Finishing a scheduled post that went through the publish checks. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(39);

CREATE FUNCTION pg_temp.id(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT format('e8000000-0000-4000-8000-%s', lpad(n::text, 12, '0'))::uuid;
$$;
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
VALUES ('d8000000-0000-4000-8000-000000000001', 'before-live@example.com', '{"provider":"email"}', '{}');
INSERT INTO cms_authors (id, slug, name) VALUES ('b8000000-0000-4000-8000-000000000001', 'live-writer', 'Writer');
INSERT INTO cms_content (id, type, title, slug, status, publish_at, scheduled_by, lock_version, deleted_at)
SELECT pg_temp.id(n), 'blog', 'Post ' || n, 'before-live-' || n, status, now() + at, 'd8000000-0000-4000-8000-000000000001', 3, deleted
FROM (VALUES
  (1, 'scheduled', interval '-1 minute', NULL::timestamptz),
  (2, 'scheduled', interval '-3 minutes', NULL),
  (3, 'scheduled', interval '-2 minutes', NULL),
  (4, 'scheduled', interval '1 hour', NULL),
  (5, 'draft', NULL, NULL),
  (6, 'scheduled', interval '-1 minute', now()),
  (7, 'scheduled', interval '-30 seconds', NULL),
  (8, 'scheduled', interval '-10 seconds', NULL)
) AS p(n, status, at, deleted);
INSERT INTO cms_content_authors (content_id, author_id)
SELECT pg_temp.id(n), 'b8000000-0000-4000-8000-000000000001' FROM generate_series(1, 8) n;

CREATE FUNCTION pg_temp.post(n integer) RETURNS text LANGUAGE sql AS $$
  SELECT row(status, publish_at IS NOT NULL, schedule_error, lock_version)::text FROM cms_content WHERE id = pg_temp.id(n);
$$;
CREATE FUNCTION pg_temp.wait_over(n integer) RETURNS void LANGUAGE sql AS $$
  UPDATE cms_schedule_failures SET retry_at = now() WHERE content_id = pg_temp.id(n);
$$;

-- What is due -------------------------------------------------------------------
SELECT results_eq(
  'SELECT content_id, lock_version FROM cms_due_scheduled(20)',
  'SELECT pg_temp.id(n), 3 FROM unnest(ARRAY[2, 3, 1, 7, 8]) WITH ORDINALITY AS t(n, o) ORDER BY o',
  'the due posts with their version, the oldest first'
);
SELECT is((SELECT count(*)::int FROM cms_due_scheduled(2)), 2, 'never more than asked for');
SELECT is(pg_temp.post(1), '(scheduled,t,,3)', 'asking changes nothing');

-- Passed ------------------------------------------------------------------------
SELECT is_empty('SELECT * FROM cms_finish_scheduled(pg_temp.id(1), 2, ''passed'')', 'another version than the one checked isn''t published');
SELECT is(pg_temp.post(1), '(scheduled,t,,3)', 'it waits for the next tick');
SELECT is_empty(format('SELECT * FROM cms_finish_scheduled(%L, 2, ''not_ready'', ARRAY[''Add a title.''])', pg_temp.id(1)), 'nor stopped');
SELECT is_empty('SELECT 1 FROM cms_schedule_failures', 'and nothing is written down about it');
SELECT is(
  (SELECT row(ok, scheduled_by, error, retry_at, result->'lock_version')::text FROM cms_finish_scheduled(pg_temp.id(1), 3, 'passed')),
  '(t,d8000000-0000-4000-8000-000000000001,,,4)', 'the version that was checked goes live'
);
SELECT is(pg_temp.post(1), '(published,f,,4)', 'and its schedule is done');
SELECT is((SELECT title FROM cms_content_published WHERE content_id = pg_temp.id(1)), 'Post 1', 'it is on the site');
SELECT is_empty('SELECT * FROM cms_finish_scheduled(pg_temp.id(1), 3, ''passed'')', 'a second scheduler with the same post does nothing');
SELECT is_empty('SELECT * FROM cms_finish_scheduled(pg_temp.id(4), 3, ''passed'')', 'a post whose time hasn''t come stays put');
SELECT is_empty('SELECT * FROM cms_finish_scheduled(pg_temp.id(5), 3, ''passed'')', 'so does one that isn''t scheduled any more');
SELECT is_empty('SELECT * FROM cms_finish_scheduled(pg_temp.id(6), 3, ''passed'')', 'and one in the trash');
SELECT is((SELECT count(*)::int FROM cms_content_published WHERE content_id <> pg_temp.id(1)), 0, 'none of them went live');

-- Didn't pass -------------------------------------------------------------------
-- A copy of the post is on the site: it has to stay exactly as it is.
INSERT INTO cms_content_published (content_id, type, slug, title, body, word_count, reading_time_minutes, noindex, is_featured, comments_enabled, first_published_at, content_updated_at)
VALUES (pg_temp.id(2), 'blog', 'before-live-2', 'What readers see', '{"type":"doc","content":[]}', 1, 1, false, false, true, now(), now());
CREATE TEMP TABLE live_before AS SELECT to_jsonb(p) AS copy FROM cms_content_published p WHERE content_id = pg_temp.id(2);
CREATE TEMP TABLE text_before AS SELECT cms_content_snapshot(pg_temp.id(2)) AS snapshot;
SELECT is(
  (SELECT row(ok, scheduled_by, result, error, retry_at)::text
   FROM cms_finish_scheduled(pg_temp.id(2), 3, 'not_ready', ARRAY['Pick a cover image.', 'Add at least one author.'])),
  '(f,d8000000-0000-4000-8000-000000000001,,not_ready,)', 'a post that doesn''t pass isn''t published or tried again'
);
SELECT is(pg_temp.post(2), '(draft,f,not_ready,4)', 'it is a draft with a code');
SELECT is(
  (SELECT row(code, problems, publish_at = now() - interval '3 minutes', retry_at)::text FROM cms_schedule_failures WHERE content_id = pg_temp.id(2)),
  row('not_ready'::text, ARRAY['Pick a cover image.', 'Add at least one author.'], true, NULL::timestamptz)::text,
  'what the checks found is kept, with the time it missed'
);
SELECT is((SELECT to_jsonb(p) FROM cms_content_published p WHERE content_id = pg_temp.id(2)), (SELECT copy FROM live_before), 'what is on the site didn''t change');
SELECT is(cms_content_snapshot(pg_temp.id(2)), (SELECT snapshot FROM text_before), 'nor did anyone''s text');
SELECT is_empty(format('SELECT 1 FROM cms_revalidate_queue WHERE after->>''id'' = %L', pg_temp.id(2)), 'and the site isn''t asked to refresh it');

-- The checks couldn't run ----------------------------------------------------------
SELECT is(
  (SELECT row(ok, error, retry_at)::text FROM cms_finish_scheduled(pg_temp.id(3), 3, 'temporary')),
  row(false, 'temporary'::text, now() + interval '1 minute')::text, 'a lookup that failed is tried again after a minute'
);
SELECT is(pg_temp.post(3), '(scheduled,t,,3)', 'and the post is still scheduled, at the same version');
SELECT is_empty('SELECT * FROM cms_finish_scheduled(pg_temp.id(3), 3, ''temporary'')', 'a second scheduler doesn''t count it twice');
SELECT is((SELECT array_agg(content_id) FROM cms_due_scheduled(20)), ARRAY[pg_temp.id(7), pg_temp.id(8)], 'until then it isn''t due');
SELECT pg_temp.wait_over(3);
SELECT is((SELECT retry_at FROM cms_finish_scheduled(pg_temp.id(3), 3, 'too_new')), now() + interval '2 minutes', 'a format the scheduler can''t read yet waits too');
SELECT is((SELECT attempts FROM cms_schedule_failures WHERE content_id = pg_temp.id(3)), 2, 'on the same count');
SELECT pg_temp.wait_over(3);
SAVEPOINT works_again;
SELECT is((SELECT ok FROM cms_finish_scheduled(pg_temp.id(3), 3, 'passed')), true, 'once the checks work again it goes live');
SELECT is_empty($$SELECT 1 FROM cms_schedule_failures WHERE content_id = pg_temp.id(3)$$, 'with nothing left to report');
ROLLBACK TO works_again;
UPDATE cms_schedule_failures SET attempts = 4 WHERE content_id = pg_temp.id(3);
SELECT is((SELECT row(error, retry_at)::text FROM cms_finish_scheduled(pg_temp.id(3), 3, 'too_new')), '(too_new,)', 'the fifth try is the last');
SELECT is(pg_temp.post(3), '(draft,f,too_new,4)', 'then it is a draft again');

-- The database's own checks still run -----------------------------------------------
DELETE FROM cms_content_authors WHERE content_id = pg_temp.id(7);
SELECT is(
  (SELECT row(ok, error)::text FROM cms_finish_scheduled(pg_temp.id(7), 3, 'passed')), '(f,no_author)',
  'what changed around the post after the check is still caught'
);
SELECT throws_ok(
  $$SELECT * FROM cms_finish_scheduled(pg_temp.id(8), 3, NULL)$$, '23502', NULL, 'no answer from the checks is never a pass'
);
SELECT throws_ok(
  $$INSERT INTO cms_schedule_failures (content_id, publish_at, code) VALUES (pg_temp.id(4), now(), 'whatever')$$,
  '23514', NULL, 'a code nobody knows is refused'
);

-- Access ------------------------------------------------------------------------
SET LOCAL ROLE anon;
SELECT throws_like('SELECT * FROM cms_due_scheduled(1)', '%permission denied for function%', 'anon can''t see what is due');
SELECT throws_like($$SELECT * FROM cms_finish_scheduled(gen_random_uuid(), 1, 'passed')$$, '%permission denied for function%', 'or publish');
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT throws_like('SELECT * FROM cms_due_scheduled(1)', '%permission denied for function%', 'nor can a signed-in user see it');
SELECT throws_like($$SELECT * FROM cms_finish_scheduled(gen_random_uuid(), 1, 'passed')$$, '%permission denied for function%', 'or publish');
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT lives_ok($$SELECT * FROM cms_due_scheduled(1), cms_finish_scheduled(gen_random_uuid(), 1, 'passed')$$, 'the scheduler can do both');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
