-- A claim takes no more rows than its limit, whatever the query plan. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(6);

-- What makes Postgres look up what is due again for every row of the table: it
-- last counted the rows when there was one, and can't hash, sort or keep them.
DELETE FROM cms_revalidate_queue;
INSERT INTO cms_assets (key, mime_type, size_bytes, status) VALUES ('cms/limit/ready', 'image/png', 1, 'ready');
INSERT INTO cms_revalidate_queue (tags, next_attempt_at) VALUES (ARRAY['cms:taxonomy'], now() + interval '1 hour');
ANALYZE cms_assets;
ANALYZE cms_revalidate_queue;
SET LOCAL plan_cache_mode = force_generic_plan;
SET LOCAL enable_hashjoin = off;
SET LOCAL enable_mergejoin = off;
SET LOCAL enable_material = off;
SET LOCAL enable_hashagg = off;
SET LOCAL enable_sort = off;

-- The oldest first, also on disk: then every row that was just claimed makes
-- room for the next one.
INSERT INTO cms_assets (key, mime_type, size_bytes, status, created_at)
SELECT 'cms/limit/' || n, 'image/png', 1, 'pending', now() - interval '900 days' + n * interval '1 day' FROM generate_series(1, 20) n;
INSERT INTO cms_revalidate_queue (tags, next_attempt_at)
SELECT ARRAY['cms:taxonomy'], now() - interval '1 hour' + n * interval '1 minute' FROM generate_series(1, 20) n;

CREATE TEMP TABLE uploads AS SELECT * FROM cms_claim_unfinished_uploads(interval '1 day', 3);
SELECT results_eq('SELECT key FROM uploads ORDER BY key', ARRAY['cms/limit/1', 'cms/limit/2', 'cms/limit/3'], 'three uploads are claimed, the oldest');
SELECT is((SELECT count(*)::int FROM cms_assets WHERE key LIKE 'cms/limit/%' AND status = 'removing'), 3, 'and no other is marked');
SELECT is((SELECT count(*)::int FROM cms_claim_unfinished_uploads(interval '1 day', 5) WHERE key LIKE 'cms/limit/%'), 5, 'the next claim keeps to its limit too');

CREATE TEMP TABLE refreshes AS SELECT * FROM cms_claim_revalidations(3, 60);
SELECT results_eq('SELECT id FROM refreshes ORDER BY id', 'SELECT id FROM cms_revalidate_queue WHERE next_attempt_at <> now() + interval ''1 hour'' ORDER BY id LIMIT 3', 'three refreshes are claimed, the oldest');
SELECT is((SELECT count(*)::int FROM cms_revalidate_queue WHERE attempts > 0), 3, 'and no other counts an attempt');
SELECT is((SELECT count(*)::int FROM cms_claim_revalidations(5, 60)), 5, 'the next claim takes the next five');

SELECT * FROM finish();
ROLLBACK;
