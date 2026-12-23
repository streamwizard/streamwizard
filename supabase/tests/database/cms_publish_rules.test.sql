-- A draft can store anything; publishing and scheduling are strict.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(40);

INSERT INTO cms_authors (id, slug, name) VALUES ('b7000000-0000-4000-8000-000000000001', 'rules-writer', 'Writer');
INSERT INTO cms_content (id, type, title, slug) VALUES
  ('e7000000-0000-4000-8000-000000000001', 'blog', 'Post', 'rules-post'),
  ('e7000000-0000-4000-8000-000000000002', 'blog', 'Setting up alerts', 'rules-alerts'),
  ('e7000000-0000-4000-8000-000000000003', 'guide', 'Guide', 'rules-guide'),
  ('e7000000-0000-4000-8000-000000000004', 'blog', 'Fourth', 'rules-fourth');
INSERT INTO cms_content_authors (content_id, author_id)
SELECT id, 'b7000000-0000-4000-8000-000000000001' FROM cms_content WHERE slug LIKE 'rules-%';

CREATE FUNCTION pg_temp.id(p_post int) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('e7000000-0000-4000-8000-00000000000' || p_post)::uuid;
$$;
CREATE FUNCTION pg_temp.save(p_post int, p_fields jsonb, p_sections jsonb DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
  SELECT cms_save_draft(pg_temp.id(p_post), NULL, NULL, p_fields, p_sections);
$$;
CREATE FUNCTION pg_temp.publish(p_post int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT cms_publish(pg_temp.id(p_post), NULL, NULL);
$$;
CREATE FUNCTION pg_temp.schedule(p_post int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT cms_schedule(pg_temp.id(p_post), NULL, NULL, now() + interval '1 day');
$$;
-- The same draft, refused by both ways to go live.
CREATE FUNCTION pg_temp.refused(p_post int, p_reason text, p_what text) RETURNS SETOF text LANGUAGE plpgsql AS $$
BEGIN
  RETURN NEXT throws_ok(format('SELECT pg_temp.publish(%s)', p_post), 'P0001', 'cms_invalid: ' || p_reason, 'not published: ' || p_what);
  RETURN NEXT throws_ok(format('SELECT pg_temp.schedule(%s)', p_post), 'P0001', 'cms_invalid: ' || p_reason, 'not scheduled: ' || p_what);
END;
$$;

-- An unfinished field doesn't keep the rest from being saved ---------------------
SELECT pg_temp.save(1, '{"slug": "my-post-", "body_text": "one"}');
SELECT is((SELECT slug || ' ' || body_text FROM cms_content WHERE id = pg_temp.id(1)), 'my-post- one', 'a half-typed slug and the text are stored');
SELECT pg_temp.refused(1, 'the slug needs lowercase letters, numbers and single dashes', 'a half-typed slug');

SELECT pg_temp.save(1, '{"slug": "", "body_text": "two"}');
SELECT is((SELECT slug || body_text FROM cms_content WHERE id = pg_temp.id(1)), 'two', 'so is no slug at all');

SELECT pg_temp.save(1, '{"slug": "rules-post", "canonical_url": "htt", "body_text": "three"}');
SELECT is((SELECT canonical_url || ' ' || body_text FROM cms_content WHERE id = pg_temp.id(1)), 'htt three', 'a half-typed canonical URL and the text are stored');
SELECT pg_temp.refused(1, 'the canonical URL has to start with https://', 'a half-typed canonical URL');

SELECT pg_temp.save(1, jsonb_build_object('canonical_url', NULL, 'title', repeat('x', 214)));
SELECT is((SELECT char_length(title) FROM cms_content WHERE id = pg_temp.id(1)), 214, 'a title that is too long is stored in full');
SELECT pg_temp.refused(1, 'the title is too long (214 of 200 characters)', 'a title that is too long');
SELECT pg_temp.save(1, jsonb_build_object('title', 'Post', 'excerpt', repeat('x', 301)));
SELECT pg_temp.refused(1, 'the excerpt is too long (301 of 300 characters)', 'an excerpt that is too long');
SELECT pg_temp.save(1, jsonb_build_object('excerpt', repeat('x', 300), 'summary', repeat('x', 401)));
SELECT pg_temp.refused(1, 'the summary is too long (401 of 400 characters)', 'a summary that is too long');
SELECT pg_temp.save(1, jsonb_build_object('summary', NULL, 'seo_title', repeat('x', 121)));
SELECT pg_temp.refused(1, 'the SEO title is too long (121 of 120 characters)', 'an SEO title that is too long');
SELECT pg_temp.save(1, jsonb_build_object('seo_title', NULL, 'seo_description', repeat('x', 301)));
SELECT pg_temp.refused(1, 'the meta description is too long (301 of 300 characters)', 'a meta description that is too long');
SELECT pg_temp.save(1, '{"seo_description": null}');

SELECT throws_ok($$SELECT pg_temp.save(1, jsonb_build_object('title', repeat('x', 10001)))$$, '23514', NULL, 'one field still has a size limit');
SELECT throws_ok($$SELECT pg_temp.save(1, '{"body": []}')$$, '23514', NULL, 'and the body still has to be a document');

-- Guides ------------------------------------------------------------------------
SELECT pg_temp.save(3, '{}', jsonb_build_array(jsonb_build_object('title', repeat('x', 201), 'anchor', 'long', 'body_text', 'kept')));
SELECT is((SELECT body_text FROM cms_guide_sections WHERE content_id = pg_temp.id(3)), 'kept', 'a section title that is too long doesn''t lose the section');
SELECT pg_temp.refused(3, 'the title of section 1 is too long (the limit is 200 characters)', 'a section title that is too long');
SELECT pg_temp.save(3, jsonb_build_object('prerequisites', jsonb_build_array(jsonb_build_object('text', repeat('x', 201)))), '[]');
SELECT pg_temp.refused(3, 'a prerequisite is too long (the limit is 200 characters)', 'a prerequisite that is too long');

-- Slugs in use ----------------------------------------------------------------------
SELECT pg_temp.save(1, '{"slug": "rules-alerts", "body_text": "four"}');
SELECT is((SELECT slug || ' ' || body_text FROM cms_content WHERE id = pg_temp.id(1)), 'rules-alerts four', 'two drafts can have the same slug');
SELECT lives_ok('SELECT pg_temp.publish(2)', 'the first one to go live gets it');
SELECT pg_temp.refused(1, 'the slug is already used by "Setting up alerts"', 'a slug that is live');
UPDATE cms_content SET slug = 'rules-alerts-renamed' WHERE id = pg_temp.id(2);
SELECT pg_temp.refused(1, 'the slug is already used by "Setting up alerts"', 'a slug that is live until its post is updated');
UPDATE cms_content SET slug = 'rules-alerts' WHERE id = pg_temp.id(3);
SELECT lives_ok($$SELECT pg_temp.save(3, '{"prerequisites": []}')$$, 'a guide');
SELECT lives_ok('SELECT pg_temp.publish(3)', 'a guide may have the slug of a blog post');

-- A scheduled post claims its slug for later.
SELECT lives_ok('SELECT pg_temp.schedule(4)', 'a slug nobody uses can be scheduled');
SELECT pg_temp.save(1, '{"slug": "rules-fourth"}');
SELECT pg_temp.refused(1, 'the slug is already used by "Fourth"', 'the slug of a scheduled post');
-- Renamed onto a live post's slug, it can't hold up that post's updates.
SELECT pg_temp.save(2, '{"slug": "rules-alerts"}');
SELECT pg_temp.save(4, '{"slug": "rules-alerts"}');
SELECT lives_ok('SELECT pg_temp.publish(2)', 'a live post can still be updated');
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

UPDATE cms_content SET publish_at = now() - interval '1 minute' WHERE id = pg_temp.id(4);
SELECT is(
  (SELECT error FROM pg_temp.run_scheduler(20) WHERE content_id = pg_temp.id(4)),
  'slug_taken', 'the scheduler holds back a slug that went live meanwhile'
);
SELECT is((SELECT status || ' ' || schedule_error FROM cms_content WHERE id = pg_temp.id(4)),
  'draft slug_taken', 'and the draft says why');

SELECT ok(NOT has_function_privilege('authenticated', 'cms_assert_publishable(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'cms_assert_publishable(uuid)', 'EXECUTE'), 'only the service role asks');

SELECT * FROM finish();
ROLLBACK;
