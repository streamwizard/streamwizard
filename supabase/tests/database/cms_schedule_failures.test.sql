-- A scheduled post that can't go live: another try, or back to a draft with a code. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(36);

INSERT INTO cms_authors (id, slug, name) VALUES ('b6000000-0000-4000-8000-000000000001', 'fail-writer', 'Writer');
INSERT INTO cms_content (id, type, title, slug, status, publish_at) VALUES
  ('e6000000-0000-4000-8000-000000000001', 'blog', 'Busy', 'fail-busy', 'scheduled', now() - interval '3 minutes'),
  ('e6000000-0000-4000-8000-000000000002', 'blog', 'Fine', 'fail-fine', 'scheduled', now() - interval '2 minutes'),
  ('e6000000-0000-4000-8000-000000000003', 'blog', 'No author', 'fail-no-author', 'scheduled', now() - interval '1 minute');
INSERT INTO cms_content_authors (content_id, author_id) VALUES
  ('e6000000-0000-4000-8000-000000000001', 'b6000000-0000-4000-8000-000000000001'),
  ('e6000000-0000-4000-8000-000000000002', 'b6000000-0000-4000-8000-000000000001');

-- Stands in for a database that is having a bad minute: publishing the post
-- titled Busy fails with whatever error the test asks for.
CREATE FUNCTION pg_temp.fail_busy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.title = 'Busy' THEN
    RAISE EXCEPTION 'canceled on conflict with row 17' USING ERRCODE = current_setting('test.sqlstate');
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER fail_busy BEFORE INSERT ON cms_content_published FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_busy();
SET LOCAL test.sqlstate = '40P01';

-- The next try is due: moves the wait that is left into the past.
CREATE FUNCTION pg_temp.wait_over() RETURNS void LANGUAGE sql AS $$
  UPDATE cms_schedule_failures SET retry_at = now() WHERE content_id = 'e6000000-0000-4000-8000-000000000001';
$$;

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

-- A temporary error -----------------------------------------------------------
CREATE TEMP TABLE first_run AS SELECT * FROM pg_temp.run_scheduler(20);
SELECT is((SELECT count(*)::int FROM first_run), 3, 'one row per due post');
SELECT is((SELECT ok FROM first_run WHERE content_id = 'e6000000-0000-4000-8000-000000000002'), true, 'the post after it still goes live');
SELECT is(
  (SELECT row(ok, error, detail, retry_at)::text FROM first_run WHERE content_id = 'e6000000-0000-4000-8000-000000000001'),
  row(false, 'temporary'::text, 'canceled on conflict with row 17'::text, now() + interval '1 minute')::text,
  'a temporary error is tried again after a minute'
);
SELECT is(
  (SELECT row(status, publish_at, schedule_error, lock_version)::text FROM cms_content WHERE id = 'e6000000-0000-4000-8000-000000000001'),
  row('scheduled'::text, now() - interval '3 minutes', NULL::text, 0)::text,
  'the post itself didn''t change, so an open editor can keep saving'
);
SELECT is_empty('SELECT * FROM pg_temp.run_scheduler(20)', 'a post waiting for its next try isn''t due');

SELECT pg_temp.wait_over();
SELECT is((SELECT retry_at FROM pg_temp.run_scheduler(20)), now() + interval '2 minutes', 'then after two minutes');
SELECT pg_temp.wait_over();
SELECT is((SELECT retry_at FROM pg_temp.run_scheduler(20)), now() + interval '4 minutes', 'then after four');

-- It worked this time.
SELECT pg_temp.wait_over();
SAVEPOINT works_again;
ALTER TABLE cms_content_published DISABLE TRIGGER fail_busy;
SELECT is((SELECT ok FROM pg_temp.run_scheduler(20)), true, 'the fourth try can still put it live');
SELECT is((SELECT status FROM cms_content WHERE id = 'e6000000-0000-4000-8000-000000000001'), 'published', 'and it is on the site');
SELECT is_empty($$SELECT 1 FROM cms_schedule_failures WHERE content_id = 'e6000000-0000-4000-8000-000000000001'$$, 'nothing left to report');
ROLLBACK TO works_again;

-- A new time starts counting again.
SAVEPOINT new_time;
UPDATE cms_content SET publish_at = now() - interval '1 minute' WHERE id = 'e6000000-0000-4000-8000-000000000001';
SELECT is((SELECT retry_at FROM pg_temp.run_scheduler(20)), now() + interval '1 minute', 'a post moved to another time starts over');
SELECT is((SELECT attempts FROM cms_schedule_failures WHERE content_id = 'e6000000-0000-4000-8000-000000000001'), 1, 'with one try on the clock');
ROLLBACK TO new_time;

-- The last try ----------------------------------------------------------------
SELECT is((SELECT retry_at FROM pg_temp.run_scheduler(20)), now() + interval '4 minutes', 'the fourth failure waits four minutes too');
SELECT pg_temp.wait_over();
SELECT is(
  (SELECT row(ok, error, retry_at)::text FROM pg_temp.run_scheduler(20)),
  row(false, 'temporary'::text, NULL::timestamptz)::text, 'the fifth is the last'
);
SELECT is(
  (SELECT row(status, publish_at, scheduled_by, schedule_error, lock_version)::text FROM cms_content WHERE id = 'e6000000-0000-4000-8000-000000000001'),
  '(draft,,,temporary,1)', 'back to a draft, without the old time'
);
SELECT is(
  (SELECT row(publish_at, attempts, retry_at)::text FROM cms_schedule_failures WHERE content_id = 'e6000000-0000-4000-8000-000000000001'),
  row(now() - interval '3 minutes', 5, NULL::timestamptz)::text, 'the missed time is kept with the failure'
);
SELECT is_empty('SELECT * FROM pg_temp.run_scheduler(20)', 'nothing is due any more');

-- A final error ---------------------------------------------------------------
SELECT is(
  (SELECT row(ok, error, retry_at)::text FROM first_run WHERE content_id = 'e6000000-0000-4000-8000-000000000003'),
  row(false, 'no_author'::text, NULL::timestamptz)::text, 'a post that isn''t ready isn''t tried again'
);
SELECT is(
  (SELECT row(status, publish_at, schedule_error)::text FROM cms_content WHERE id = 'e6000000-0000-4000-8000-000000000003'),
  '(draft,,no_author)', 'it is a draft with a code'
);

UPDATE cms_content SET status = 'scheduled', publish_at = now() - interval '1 second', schedule_error = NULL
  WHERE id = 'e6000000-0000-4000-8000-000000000001';
SET LOCAL test.sqlstate = 'XX000';
SELECT is(
  (SELECT row(error, retry_at)::text FROM pg_temp.run_scheduler(20)),
  row('unknown'::text, NULL::timestamptz)::text, 'an error we don''t know is final'
);

-- Codes -----------------------------------------------------------------------
SELECT is(cms_schedule_error_code('23505', 'duplicate key value violates unique constraint "cms_content_published_slug_key"'), 'slug_taken', 'slug clash');
SELECT is(cms_schedule_error_code('P0001', 'cms_invalid: the slug is already used by "temporary"'), 'slug_taken', 'slug clash the function saw coming');
SELECT is(cms_schedule_error_code('P0001', 'cms_invalid: a title is required'), 'no_title', 'no title');
SELECT is(cms_schedule_error_code('P0001', 'cms_invalid: something else'), 'not_ready', 'any other check');
SELECT is(cms_schedule_error_code('23505', 'duplicate key value violates unique constraint "cms_revisions_pkey"'), 'unknown', 'another unique violation');
SELECT is(
  (SELECT array_agg(DISTINCT cms_schedule_error_code(s, '')) FROM unnest(ARRAY['08006', '40001', '40P01', '53300', '55P03', '57P03', '58030']) s),
  ARRAY['temporary'], 'the errors worth another try'
);

-- Trash -----------------------------------------------------------------------
SELECT lives_ok($$SELECT cms_trash('e6000000-0000-4000-8000-000000000003', NULL, NULL)$$, 'a failed post can go in the trash');
SELECT is((SELECT schedule_error FROM cms_content WHERE id = 'e6000000-0000-4000-8000-000000000003'), NULL, 'and leaves its failure behind');

-- Access ----------------------------------------------------------------------
SET LOCAL ROLE anon;
SELECT throws_like('SELECT * FROM cms_schedule_failures', '%permission denied%', 'anon can''t read the failures');
SELECT throws_like('SELECT * FROM cms_due_scheduled(1)', '%permission denied%', 'or ask the scheduler what is due');
SELECT throws_like($$SELECT * FROM cms_finish_scheduled('e6000000-0000-4000-8000-000000000001', 0, 'passed')$$, '%permission denied%', 'or put it live');
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT throws_like('SELECT * FROM cms_schedule_failures', '%permission denied%', 'nor can a signed-in user');
SELECT throws_like('SELECT * FROM cms_due_scheduled(1)', '%permission denied%', 'who can''t ask the scheduler what is due either');
SELECT throws_like($$SELECT * FROM cms_finish_scheduled('e6000000-0000-4000-8000-000000000001', 0, 'passed')$$, '%permission denied%', 'or put it live');
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT lives_ok($$SELECT f.* FROM cms_due_scheduled(1) d, cms_finish_scheduled(d.content_id, d.lock_version, 'passed') f$$, 'the scheduler can do both');
RESET ROLE;
SELECT ok(NOT has_function_privilege('anon', 'public.cms_claim_due_scheduled(integer)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.cms_claim_due_scheduled(integer)', 'EXECUTE'),
  'the previous release''s single-step function is for the scheduler only');

SELECT * FROM finish();
ROLLBACK;
