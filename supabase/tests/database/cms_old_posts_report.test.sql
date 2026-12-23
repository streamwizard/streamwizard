-- The monthly message about old posts: once a month, whatever runs twice. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(14);

CREATE FUNCTION pg_temp.queued() RETURNS int LANGUAGE sql AS $$
  SELECT count(*)::int FROM platform_events WHERE event_type = 'content.outdated';
$$;

-- Who can reach it -------------------------------------------------------------
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.cms_old_posts_reports'::regclass), 'RLS is on');
SELECT ok(NOT has_table_privilege(r, 'public.cms_old_posts_reports', 'SELECT, INSERT, UPDATE, DELETE'), r || ' has no access to the table')
  FROM unnest(ARRAY['anon', 'authenticated']) r;
SELECT ok(NOT has_function_privilege(r, 'public.cms_report_old_posts(jsonb)', 'EXECUTE'), r || ' cannot send it')
  FROM unnest(ARRAY['anon', 'authenticated']) r;

-- A message that can't be queued ---------------------------------------------------
CREATE FUNCTION pg_temp.refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no'; END; $$;
CREATE TRIGGER refuse BEFORE INSERT ON platform_events FOR EACH ROW EXECUTE FUNCTION pg_temp.refuse();
SELECT throws_ok($$ SELECT cms_report_old_posts('{"total": 1}') $$, 'P0001', 'the message about old posts could not be queued', 'a message that could not be queued is an error');
SELECT is_empty($$ SELECT 1 FROM cms_old_posts_reports $$, 'and leaves the month open for the next try');
DROP TRIGGER refuse ON platform_events;

-- One a month ------------------------------------------------------------------------
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;
SET LOCAL ROLE service_role;
SELECT is(cms_report_old_posts('{"total": 2}'), true, 'the first of the month goes out');
SELECT is(cms_report_old_posts('{"total": 3}'), false, 'the second does not');
SELECT is(pg_temp.queued(), 1, 'one message is queued');
SELECT is((SELECT payload FROM platform_events WHERE event_type = 'content.outdated'), '{"total": 2}'::jsonb, 'with what was asked for');
SELECT is((SELECT month FROM cms_old_posts_reports), date_trunc('month', now() AT TIME ZONE 'UTC')::date, 'under this month');

UPDATE cms_old_posts_reports SET month = (month - interval '1 month')::date;
SELECT is(cms_report_old_posts('{"total": 3}'), true, 'the next month has its own');
SELECT is(pg_temp.queued(), 2, 'so there are two');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
