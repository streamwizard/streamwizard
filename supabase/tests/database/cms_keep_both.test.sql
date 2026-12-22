-- Both sides of a conflict go into the history before anyone chooses.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(26);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('a7000000-0000-4000-8000-000000000001', 'sw692-alex@test.local', '{"provider":"email"}', '{}'),
  ('a7000000-0000-4000-8000-000000000002', 'sw692-sam@test.local', '{"provider":"email"}', '{}');
INSERT INTO cms_authors (id, slug, name) VALUES ('b7000000-0000-4000-8000-000000000001', 'k-one', 'One');
INSERT INTO cms_categories (id, slug, name) VALUES ('c7000000-0000-4000-8000-000000000001', 'k-obs', 'OBS');
INSERT INTO cms_tags (id, slug, name) VALUES
  ('d7000000-0000-4000-8000-000000000001', 'k-a', 'A'), ('d7000000-0000-4000-8000-000000000002', 'k-b', 'B');
INSERT INTO cms_content (id, type, title, slug) VALUES
  ('e7000000-0000-4000-8000-000000000001', 'guide', 'Opened', 'k-guide'),
  ('e7000000-0000-4000-8000-000000000002', 'blog', 'Related', 'k-related'),
  ('e7000000-0000-4000-8000-000000000003', 'blog', 'Untouched', 'k-untouched');

-- versions(post): "kind title writer" per version, oldest first.
CREATE FUNCTION pg_temp.versions(p_post int DEFAULT 1) RETURNS text[] LANGUAGE sql AS $$
  SELECT array_agg(kind || ' ' || (snapshot->>'title') || ' ' || coalesce(right(created_by::text, 1), '-') ORDER BY created_at)
  FROM cms_revisions WHERE content_id = ('e7000000-0000-4000-8000-00000000000' || p_post)::uuid;
$$;
CREATE FUNCTION pg_temp.kept(p_title text) RETURNS cms_revisions LANGUAGE sql AS $$
  SELECT r FROM cms_revisions r WHERE kind = 'conflict' AND snapshot->>'title' = p_title;
$$;
CREATE FUNCTION pg_temp.v() RETURNS integer LANGUAGE sql AS $$
  SELECT content_version FROM cms_content WHERE id = 'e7000000-0000-4000-8000-000000000001';
$$;
-- keep(title, on): Alex keeps their whole draft, written over version `on` of the text.
CREATE FUNCTION pg_temp.keep(p_title text, p_on integer) RETURNS void LANGUAGE sql AS $$
  SELECT cms_keep_both(
    'e7000000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000001', p_on,
    jsonb_build_object('title', p_title, 'slug', 'k-mine', 'word_count', 7, 'noindex', true, 'pinned_rank', 3,
      'body', '{"type": "doc", "content": [{"type": "paragraph"}]}'::jsonb),
    '[{"id": "f7000000-0000-4000-8000-000000000001", "title": "S", "anchor": "s", "body": {"type": "doc", "content": []}, "body_text": ""}]',
    '{b7000000-0000-4000-8000-000000000001}', '{c7000000-0000-4000-8000-000000000001}',
    '{d7000000-0000-4000-8000-000000000002,d7000000-0000-4000-8000-000000000001}', '{e7000000-0000-4000-8000-000000000002}'
  );
$$;

-- Sam saves twice: only the first save is in the history, the draft itself isn't.
SELECT cms_save_draft('e7000000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000002', NULL, '{"title": "Sam early"}');
SELECT cms_save_draft('e7000000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000002', NULL, '{"title": "Sam"}');
SELECT is(pg_temp.versions(), ARRAY['autosave Sam early 2'], 'what Sam saved last isn''t in the history yet');
CREATE TEMP TABLE before_keep AS SELECT to_jsonb(c) AS post FROM cms_content c WHERE id = 'e7000000-0000-4000-8000-000000000001';

-- Sam saved in the meantime -------------------------------------------------------
SELECT throws_ok(format('SELECT pg_temp.keep(''Alex'', %s)', pg_temp.v() - 1), 'P0001', 'cms_conflict', 'on an older version it is a conflict');
SELECT is(pg_temp.versions(), ARRAY['autosave Sam early 2'], 'and then neither side is stored');

-- Both sides ------------------------------------------------------------------------
SELECT pg_temp.keep('Alex', pg_temp.v());
SELECT is(
  pg_temp.versions(), ARRAY['autosave Sam early 2', 'conflict Sam 2', 'conflict Alex 1'],
  'both sides are kept, each credited to who wrote it'
);
SELECT is(
  (SELECT to_jsonb(c) FROM cms_content c WHERE id = 'e7000000-0000-4000-8000-000000000001'), (SELECT post FROM before_keep),
  'the draft and its version numbers stay as they are'
);
SELECT is(
  (pg_temp.kept('Sam')).created_at, (SELECT draft_saved_at FROM cms_content WHERE id = 'e7000000-0000-4000-8000-000000000001'),
  'the draft''s side is dated when it was written'
);
SELECT pg_temp.keep('Alex', pg_temp.v());
SELECT is(array_length(pg_temp.versions(), 1), 3, 'asking again after a lost answer stores nothing twice');
SELECT pg_temp.keep('Alex again', pg_temp.v());
SELECT is(
  pg_temp.versions(), ARRAY['autosave Sam early 2', 'conflict Sam 2', 'conflict Alex 1', 'conflict Alex again 1'],
  'text typed since is one more version'
);

-- The kept side is a version like any other -----------------------------------------
SELECT is(
  cms_save_draft(
    'e7000000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000001', NULL,
    '{"title": "Alex", "slug": "k-mine", "word_count": 7, "noindex": true, "pinned_rank": 3, "body": {"type": "doc", "content": [{"type": "paragraph"}]}}',
    '[{"id": "f7000000-0000-4000-8000-000000000001", "title": "S", "anchor": "s", "body": {"type": "doc", "content": []}, "body_text": ""}]',
    '{b7000000-0000-4000-8000-000000000001}', '{c7000000-0000-4000-8000-000000000001}',
    '{d7000000-0000-4000-8000-000000000002,d7000000-0000-4000-8000-000000000001}', '{e7000000-0000-4000-8000-000000000002}', 'none',
    p_expected_content_version => pg_temp.v(), p_editor_id => '97000000-0000-4000-8000-000000000001', p_save_number => 1
  )->>'content_version', (SELECT (post->>'content_version')::integer + 1 FROM before_keep)::text,
  'the version that was compared can be saved over'
);
SELECT is(
  cms_content_snapshot('e7000000-0000-4000-8000-000000000001'), (pg_temp.kept('Alex')).snapshot,
  'the kept side is exactly what saving it would have given'
);
SELECT is(array_length(pg_temp.versions(), 1), 4, 'that save adds no version of its own: Sam''s text is there already');

SELECT cms_save_draft('e7000000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000001', NULL, '{"title": "Moved on"}', '[]', p_tag_ids => '{}');
SELECT cms_restore_revision(
  'e7000000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000001', NULL, (pg_temp.kept('Alex')).id, '{noindex,pinned_rank}'
);
SELECT is(
  cms_content_snapshot('e7000000-0000-4000-8000-000000000001'), (pg_temp.kept('Alex')).snapshot,
  'and restoring it brings all of it back'
);

-- The smallest cases ------------------------------------------------------------------
SELECT cms_keep_both('e7000000-0000-4000-8000-000000000003', 'a7000000-0000-4000-8000-000000000001', NULL, '{"title": "Copy"}');
SELECT is(pg_temp.versions(3), ARRAY['conflict Copy 1'], 'a post nobody saved only gets the text that was sent');
SELECT is(
  (pg_temp.kept('Copy')).snapshot, cms_content_snapshot('e7000000-0000-4000-8000-000000000003') || '{"title": "Copy"}',
  'what wasn''t sent is as it is in the draft'
);
SELECT cms_keep_both('e7000000-0000-4000-8000-000000000003', NULL, NULL, '{}');
SELECT cms_keep_both('e7000000-0000-4000-8000-000000000003', NULL, NULL, '{"title": "Untouched"}');
SELECT is(array_length(pg_temp.versions(3), 1), 1, 'text the draft has already isn''t stored');
SELECT cms_keep_both(
  'e7000000-0000-4000-8000-000000000003', NULL, NULL,
  '{"title": "Odd", "id": "e7000000-0000-4000-8000-000000000001", "type": "guide", "status": "published", "lock_version": 99, "nonsense": 1}'
);
SELECT is(
  (pg_temp.kept('Odd')).snapshot, cms_content_snapshot('e7000000-0000-4000-8000-000000000003') || '{"title": "Odd"}',
  'only fields a version has are stored, and never another id or type'
);

SELECT cms_save_draft('e7000000-0000-4000-8000-000000000003', 'a7000000-0000-4000-8000-000000000002', NULL, '{"title": "Saved version"}', p_revision => 'manual');
SELECT cms_keep_both('e7000000-0000-4000-8000-000000000003', 'a7000000-0000-4000-8000-000000000001', NULL, '{"title": "Other"}');
SELECT is(
  (SELECT array_agg(kind ORDER BY created_at) FROM cms_revisions WHERE snapshot->>'title' = 'Saved version'), ARRAY['manual'],
  'a draft that is the newest version already isn''t stored again'
);

-- An image only a kept side has still counts as used.
INSERT INTO cms_assets (id, key, mime_type, size_bytes, width, height, alt, status) VALUES
  ('fb000000-0000-4000-8000-000000000001', 'cms/pgtap/keep.png', 'image/png', 100, 16, 9, 'x', 'ready');
SELECT cms_keep_both('e7000000-0000-4000-8000-000000000003', NULL, NULL, '{"title": "Pic", "cover_asset_id": "fb000000-0000-4000-8000-000000000001"}');
SELECT ok(
  'fb000000-0000-4000-8000-000000000001' IN (SELECT cms_referenced_asset_ids()), 'an image only a kept side has counts as used'
);

-- Gone, and who may call it -----------------------------------------------------------
SELECT cms_trash('e7000000-0000-4000-8000-000000000003', NULL, NULL);
SELECT throws_ok(
  $$SELECT cms_keep_both('e7000000-0000-4000-8000-000000000003', NULL, NULL, '{"title": "Late"}')$$,
  'P0001', 'cms_not_found', 'a post in the trash refuses it'
);
SELECT throws_ok(
  $$SELECT cms_keep_both('e7000000-0000-4000-8000-0000000000ff', NULL, NULL, '{}')$$, 'P0001', 'cms_not_found', 'and so does one that isn''t there'
);
SELECT throws_ok(
  $$INSERT INTO cms_revisions (content_id, kind, snapshot) VALUES ('e7000000-0000-4000-8000-000000000001', 'other', '{}')$$,
  '23514', NULL, 'an unknown kind is still refused'
);
CREATE FUNCTION pg_temp.may(p_role text) RETURNS boolean LANGUAGE sql AS $$
  SELECT has_function_privilege(p_role, 'public.cms_keep_both(uuid, uuid, integer, jsonb, jsonb, uuid[], uuid[], uuid[], uuid[])', 'EXECUTE');
$$;
SELECT ok(NOT pg_temp.may('anon'), 'anon can''t call it');
SELECT ok(NOT pg_temp.may('authenticated'), 'authenticated can''t call it');
SELECT ok(pg_temp.may('service_role'), 'the server can');

SELECT ok(
  (SELECT count(*) = count(DISTINCT created_at) FROM cms_revisions WHERE content_id = 'e7000000-0000-4000-8000-000000000001'),
  'every version has its own moment, so the list has one order'
);
SELECT ok(
  (SELECT bool_and(snapshot ?& ARRAY['sections', 'author_ids', 'category_ids', 'tag_ids', 'related_ids', 'title', 'body']) FROM cms_revisions WHERE kind = 'conflict'),
  'a kept side always is a whole version'
);

SELECT * FROM finish();
ROLLBACK;
