-- The text a comment on a draft quotes. Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(23);

CREATE FUNCTION pg_temp.u(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('a7210000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.c(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('c7210000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.post() RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT 'e7210000-0000-4000-8000-000000000001'::uuid $$;
CREATE FUNCTION pg_temp.quoted(n int) RETURNS text LANGUAGE sql AS $$
  SELECT payload->>'quote' FROM public.platform_events
  WHERE event_type = 'content.commented' AND payload->>'comment_id' = pg_temp.c(n)::text $$;

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
  SELECT pg_temp.u(n), 'cms-quotes-' || n || '@example.com', '{"provider":"email"}', '{}' FROM generate_series(1, 2) n;
INSERT INTO public.cms_content (id, type, title, slug, body_text) VALUES (pg_temp.post(), 'blog', 'Quoted', 'quoted-post', 'words');

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;
SET LOCAL ROLE service_role;

-- Stored with the comment ----------------------------------------------------------
SELECT is((public.cms_add_comment(pg_temp.c(1), pg_temp.post(), pg_temp.u(1), 'Still true?', p_quote => 'Open OBS.',
  p_quote_place => '{"before": "First. ", "after": ""}')).quote, 'Open OBS.', 'a comment has the text it is about');
SELECT results_eq('SELECT quote, quote_place FROM public.cms_list_comments(pg_temp.post())',
  $$SELECT 'Open OBS.', '{"before": "First. ", "after": ""}'::jsonb$$, 'and lists it, with what it is found by');
SELECT is(pg_temp.quoted(1), 'Open OBS.', 'its event has the text too');
SELECT is((SELECT payload ? 'quote_place' FROM public.platform_events WHERE payload->>'comment_id' = pg_temp.c(1)::text), false, 'and not the rest');

-- What the release before this one sends
SELECT is((public.cms_add_comment(p_id => pg_temp.c(2), p_content_id => pg_temp.post(), p_author => pg_temp.u(1), p_body => 'All of it',
  p_section_id => NULL, p_anchor => 'audio', p_parent_id => NULL, p_section => 'Audio', p_mentions => '{}')).quote, NULL, 'a comment without a quote still works');
SELECT is(pg_temp.quoted(2), NULL, 'and its event has none');

-- Sent again
SELECT is((public.cms_add_comment(pg_temp.c(1), pg_temp.post(), pg_temp.u(1), 'Still true?', p_quote => 'Open OBS.')).id, pg_temp.c(1), 'the same comment again is the stored one');
SELECT throws_ok($$SELECT public.cms_add_comment(pg_temp.c(1), pg_temp.post(), pg_temp.u(1), 'Still true?', p_quote => 'Close OBS.')$$, '23505', NULL, 'about another text it is another comment');
SELECT throws_ok($$SELECT public.cms_add_comment(pg_temp.c(1), pg_temp.post(), pg_temp.u(1), 'Still true?')$$, '23505', NULL, 'and so it is without one');

-- Limits ---------------------------------------------------------------------------
SELECT public.cms_add_comment(pg_temp.c(3), pg_temp.post(), pg_temp.u(1), 'Long', p_quote => repeat('é', 300));
SELECT is(pg_temp.quoted(3), repeat('é', 200) || '…', 'a long quote is cut in the event');
SELECT throws_ok($$SELECT public.cms_add_comment(pg_temp.c(4), pg_temp.post(), pg_temp.u(1), 'x', p_quote => repeat('é', 301))$$, '23514', NULL, '300 characters is the most');
SELECT throws_ok($$SELECT public.cms_add_comment(pg_temp.c(4), pg_temp.post(), pg_temp.u(1), 'x', p_quote => '')$$, '23514', NULL, 'an empty quote is none');
SELECT throws_ok($$SELECT public.cms_add_comment(pg_temp.c(4), pg_temp.post(), pg_temp.u(1), 'x', p_quote_place => '{}')$$, '23514', NULL, 'a place without a quote is nothing');
SELECT throws_ok($$SELECT public.cms_add_comment(pg_temp.c(4), pg_temp.post(), pg_temp.u(1), 'x', p_quote => 'y', p_quote_place => '[]')$$, '23514', NULL, 'a place is an object');
SELECT throws_ok($$SELECT public.cms_add_comment(pg_temp.c(4), pg_temp.post(), pg_temp.u(1), 'x', p_quote => 'y', p_quote_place => jsonb_build_object('before', repeat('z', 1000)))$$, '23514', NULL, 'and not a big one');
SELECT is((SELECT count(*)::int FROM public.cms_comments WHERE id = pg_temp.c(4)), 0, 'none of those is stored');

-- Deleted ----------------------------------------------------------------------------
SELECT public.cms_add_comment(pg_temp.c(5), pg_temp.post(), pg_temp.u(2), 'Yes', p_parent_id => pg_temp.c(1));
SELECT is(public.cms_delete_comment(pg_temp.post(), pg_temp.c(1), pg_temp.u(2)), 'not_yours', 'still only its writer deletes it');
SELECT is((SELECT quote FROM public.cms_comments WHERE id = pg_temp.c(1)), 'Open OBS.', 'which changes nothing');
SELECT is(public.cms_delete_comment(pg_temp.post(), pg_temp.c(1), pg_temp.u(1)), 'emptied', 'deleted while it has a reply');
SELECT results_eq('SELECT body, quote, quote_place FROM public.cms_comments WHERE id = pg_temp.c(1)',
  $$SELECT ''::text, NULL::text, NULL::jsonb$$, 'the quote is gone with the text');
SELECT is(public.cms_delete_comment(pg_temp.post(), pg_temp.c(5), pg_temp.u(2)), 'deleted', 'the last reply still takes the placeholder along');
SELECT is((SELECT count(*)::int FROM public.cms_comments WHERE id IN (pg_temp.c(1), pg_temp.c(5))), 0, 'and nothing is left');
RESET ROLE;

-- Access: cms_comment_notifications.test.sql has cms_add_comment, and this the one that was rewritten.
SELECT ok(NOT has_function_privilege('authenticated', 'public.cms_delete_comment(uuid, uuid, uuid)', 'EXECUTE'), 'a signed-in user still can''t delete one');

SELECT * FROM finish();
ROLLBACK;
