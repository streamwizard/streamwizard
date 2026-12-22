-- cms_content_stats: totals per post, for the server only. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(15);

INSERT INTO cms_content (id, type, title, slug) VALUES
  ('e7000000-0000-4000-8000-000000000001', 'blog', 'Read a lot', 'stats-read'),
  ('e7000000-0000-4000-8000-000000000002', 'blog', 'Never public', 'stats-draft');

-- Who can reach it -------------------------------------------------------------
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.cms_content_stats'::regclass), 'RLS is on');
SELECT ok(NOT has_table_privilege(r, 'public.cms_content_stats', p), r || ' has no ' || p)
  FROM unnest(ARRAY['anon', 'authenticated']) r, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p;

SET LOCAL ROLE service_role;
SELECT lives_ok($$ INSERT INTO cms_content_stats (content_id, views, readers, finished, read_seconds, measured_at)
  VALUES ('e7000000-0000-4000-8000-000000000001', 12, 9, 4, 95, now()) $$, 'the server writes it');
SELECT is((SELECT views FROM cms_content_stats), 12, 'and reads it back');
RESET ROLE;

-- Numbers that can't be true ----------------------------------------------------
SELECT throws_ok($$ UPDATE cms_content_stats SET finished = 10 $$, '23514', NULL, 'more readers at the end than at the start');
SELECT throws_ok($$ UPDATE cms_content_stats SET views = 8 $$, '23514', NULL, 'fewer views than readers');
SELECT throws_ok($$ INSERT INTO cms_content_stats (content_id, views, readers, finished, measured_at)
  VALUES ('e7000000-0000-4000-8000-0000000000ff', 1, 1, 0, now()) $$, '23503', NULL, 'a post that does not exist');

-- The row goes with its post ------------------------------------------------------
DELETE FROM cms_content WHERE id = 'e7000000-0000-4000-8000-000000000001';
SELECT is_empty($$ SELECT 1 FROM cms_content_stats $$, 'deleting the post deletes its numbers');

SELECT * FROM finish();
ROLLBACK;
