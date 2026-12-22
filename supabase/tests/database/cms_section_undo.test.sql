-- A guide section that is deleted, saved, and put back. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(5);

CREATE FUNCTION pg_temp.section(p_id text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id', 'f2690000-0000-4000-8000-00000000000' || p_id, 'title', 'Section ' || p_id, 'anchor', 'old-link-' || p_id);
$$;
CREATE FUNCTION pg_temp.save(VARIADIC p_ids text[]) RETURNS jsonb LANGUAGE sql AS $$
  SELECT cms_save_draft('e2690000-0000-4000-8000-000000000001', NULL, NULL, '{}', (SELECT jsonb_agg(pg_temp.section(id)) FROM unnest(p_ids) id));
$$;
CREATE FUNCTION pg_temp.sections() RETURNS jsonb LANGUAGE sql AS $$
  SELECT cms_content_snapshot('e2690000-0000-4000-8000-000000000001')->'sections';
$$;
INSERT INTO cms_content (id, type, title, slug) VALUES ('e2690000-0000-4000-8000-000000000001', 'guide', 'Guide', 'pgtap-guide');
SELECT pg_temp.save('1', '2', '3');
CREATE TEMP TABLE before AS SELECT pg_temp.sections() AS sections;
INSERT INTO cms_comments (content_id, anchor, body) VALUES ('e2690000-0000-4000-8000-000000000001', 'old-link-2', 'About section 2');

SELECT pg_temp.save('1', '3');
SELECT is(jsonb_array_length(pg_temp.sections()), 2, 'an autosave stores the guide without the deleted section');
SELECT is((SELECT anchor FROM cms_comments WHERE body = 'About section 2'), 'old-link-2', 'a comment on it stays');
SELECT lives_ok($$SELECT pg_temp.save('1', '2', '3')$$, 'the section can come back with the id it had');
SELECT is(pg_temp.sections(), (SELECT sections FROM before), 'in its place, with its link');
SELECT is(
  (SELECT s->>'title' FROM jsonb_array_elements(pg_temp.sections()) s JOIN cms_comments c ON c.anchor = s->>'anchor'),
  'Section 2', 'and the comment is about it again');

SELECT * FROM finish();
ROLLBACK;
