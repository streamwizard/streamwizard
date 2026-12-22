-- Preview links for the editor and for sharing. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(8);

INSERT INTO cms_content (id, type, title, slug, status) VALUES
  ('e8000000-0000-4000-8000-000000000001', 'blog', 'Links', 'links', 'draft');

-- An admin app from before the columns inserts these four fields.
INSERT INTO cms_preview_tokens (content_id, token_hash, expires_at, created_by) VALUES
  ('e8000000-0000-4000-8000-000000000001', sha256('old app'::bytea), now() + interval '1 day', NULL);
SELECT results_eq(
  $$SELECT purpose, label, last_opened_at FROM cms_preview_tokens WHERE token_hash = sha256('old app'::bytea)$$,
  $$VALUES ('share'::text, NULL::text, NULL::timestamptz)$$,
  'a link made without a purpose is a shared one'
);

PREPARE add_link(text, text) AS
  INSERT INTO cms_preview_tokens (content_id, token_hash, expires_at, purpose, label)
  VALUES ('e8000000-0000-4000-8000-000000000001', sha256(random()::text::bytea), now() + interval '1 hour', $1, $2);
SELECT lives_ok($$EXECUTE add_link('editor', NULL)$$, 'the editor makes its own links');
SELECT lives_ok($$EXECUTE add_link('share', 'Review by Sam')$$, 'a shared link can say what it is for');
SELECT lives_ok($$EXECUTE add_link('share', repeat('é', 80))$$, 'a label takes 80 characters');
SELECT throws_ok($$EXECUTE add_link('share', repeat('x', 81))$$, '23514', NULL, 'and no more');
SELECT throws_ok($$EXECUTE add_link('public', NULL)$$, '23514', NULL, 'no other purposes');

SET LOCAL ROLE authenticated;
SELECT throws_ok('SELECT purpose FROM cms_preview_tokens', '42501', NULL, 'a signed-in user cannot read the links');
SELECT throws_ok('UPDATE cms_preview_tokens SET last_opened_at = now()', '42501', NULL, 'or change them');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
