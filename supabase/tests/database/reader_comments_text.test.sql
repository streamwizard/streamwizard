-- What the text of a reader comment may hold (SW-708). The site cleans a text
-- before it sends it; the table refuses what a direct call would leave in.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(31);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
  VALUES ('a7081000-0000-4000-8000-000000000001', 'sw708-text@example.test', '{"provider":"email"}', '{}');
INSERT INTO public.cms_content (id, type, slug) VALUES ('e7081000-0000-4000-8000-000000000001', 'blog', 'sw708-text');
INSERT INTO public.reader_commenters (user_id) VALUES ('a7081000-0000-4000-8000-000000000001');

CREATE FUNCTION pg_temp.stores(p_body text) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE v_body text;
BEGIN
  INSERT INTO public.reader_comments (id, content_id, user_id, body, status)
  VALUES (gen_random_uuid(), 'e7081000-0000-4000-8000-000000000001', 'a7081000-0000-4000-8000-000000000001', p_body, 'waiting')
  RETURNING body INTO v_body;
  RETURN v_body = p_body;
EXCEPTION WHEN check_violation THEN
  RETURN false;
END $$;

SELECT ok(pg_temp.stores(v), 'stored as it is: ' || what) FROM (VALUES
  ('a sentence', 'Thanks, this fixed my alerts!'),
  ('HTML, which is only text', '<script>alert(1)</script> <a href="https://x.test">x</a>'),
  ('a paragraph break', E'One\n\nTwo'),
  ('a tab', E'a\tb'),
  ('Arabic', 'شكرا على الشرح'),
  ('Hebrew with vowel marks', 'שָׁלוֹם'),
  ('Persian with a joiner', E'\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645'),
  ('an emoji made of several', E'\U0001F468\u200D\U0001F469\u200D\U0001F467'),
  ('only a heart', E'\u2764\uFE0F'),
  ('1000 characters', repeat('x', 1000)),
  ('30 line breaks', 'a' || repeat(E'\nb', 30))
) AS t(what, v);

SELECT ok(NOT pg_temp.stores(v), 'refused: ' || what) FROM (VALUES
  ('nothing', ''),
  ('only spaces', '   '),
  ('only a joiner', E'\u200D'),
  ('only blank spaces of another kind', E'\u00A0\u3000'),
  ('1001 characters', repeat('x', 1001)),
  ('31 line breaks', 'a' || repeat(E'\nb', 31)),
  ('three line breaks in a row', E'a\n\n\nb'),
  ('a space at the end', 'a '),
  ('a line break at the start', E'\na'),
  ('a carriage return', E'a\r\nb'),
  ('a control character', E'a\u0007b'),
  ('text that is turned around', E'abc\u202Edef'),
  ('an isolate', E'\u2066abc\u2069'),
  ('a zero-width space', E'a\u200Bb'),
  ('a byte order mark', E'a\uFEFFb'),
  ('a soft hyphen', E'a\u00ADb'),
  ('a line separator', E'a\u2028b'),
  ('a blank letter', E'a\u3164b'),
  ('tag characters', E'a\U000E0041b')
) AS t(what, v);

SELECT is(public.strip_hidden_characters(E'a\u202Eb\u200Bc\n\td\u200De'), E'abc\n\td\u200De', 'the same characters are dropped where a text is cleaned');

SELECT * FROM finish();
ROLLBACK;
