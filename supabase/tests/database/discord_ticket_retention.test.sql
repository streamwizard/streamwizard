-- purge_old_discord_ticket_transcripts: 12 months after a ticket closed, the
-- conversation, what the opener wrote, who opened it and who was added to it
-- go (20270205100100). The number, category, dates, rating and the staff who
-- handled it stay. transcript_files_purged_at is stamped by rest-api once the
-- image copies are gone from storage, never before the purge (20270205100000).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(26);

-- Access and schedule ------------------------------------------------------------
SELECT ok(NOT has_function_privilege('anon', 'public.purge_old_discord_ticket_transcripts()', 'EXECUTE'), 'anon cannot run the ticket purge');
SELECT ok(NOT has_function_privilege('authenticated', 'public.purge_old_discord_ticket_transcripts()', 'EXECUTE'), 'authenticated cannot run the ticket purge');
SELECT isnt_empty($$SELECT 1 FROM cron.job WHERE jobname = 'purge-old-discord-ticket-transcripts'$$, 'the job is scheduled');
SELECT is((SELECT proconfig FROM pg_proc WHERE oid = 'public.purge_old_discord_ticket_transcripts()'::regprocedure),
  ARRAY['search_path=""'], 'the purge runs with an empty search_path');

-- Fixtures -----------------------------------------------------------------------
-- Opener 953000000000000a1 has an account; staff member ...s1 handled the tickets.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('53000000-0000-4000-8000-0000000000a1', 'sw530-opener@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.discord_ticket_categories (guild_id, slug, name) VALUES ('9530000000000000g1', 'general', 'General');

-- 01 closed 13 months ago, 02 closed 11 months ago, 03 still open after 2 years.
INSERT INTO public.discord_tickets (id, guild_id, ticket_number, channel_id, category, status, created_at, closed_at,
  opener_discord_user_id, opener_name, opener_user_id, subject, description, references_message_url,
  claimed_by_discord_user_id, claimed_by_name, closed_by_discord_user_id, closed_by_name,
  close_requested_by, close_code, close_reason, feedback_rating, feedback_comment)
SELECT ('53000000-0000-4000-8000-00000000010' || n)::uuid, '9530000000000000g1', 5300 + n, 'sw530-ch' || n, 'general',
  st::public.discord_ticket_status, now() - interval '2 years', now() - closed,
  '953000000000000a1', 'sw530_opener', '53000000-0000-4000-8000-0000000000a1', 'My overlay is broken', 'It shows my address',
  'https://discord.test/channels/1/2/3',
  '953000000000000s1', 'sw530_staff', CASE WHEN st = 'closed' THEN '953000000000000s1' END, CASE WHEN st = 'closed' THEN 'sw530_staff' END,
  '953000000000000a1', CASE WHEN st = 'closed' THEN 'manual' END, 'Solved in voice', 4, 'Thanks, quick help'
FROM (VALUES (1, 'closed', interval '13 months'), (2, 'closed', interval '11 months'), (3, 'open', NULL)) v(n, st, closed);

INSERT INTO public.discord_ticket_messages (ticket_id, message_id, author_discord_id, author_name, content, created_at)
SELECT id, 'sw530-m-' || ticket_number, '953000000000000a1', 'sw530_opener', 'Here is a screenshot', created_at
FROM public.discord_tickets WHERE guild_id = '9530000000000000g1';
INSERT INTO public.discord_ticket_events (ticket_id, type, actor_discord_id, actor_name, detail)
SELECT id, 'renamed', '953000000000000a1', 'sw530_opener', '{"from": "Help", "to": "My overlay is broken"}'
FROM public.discord_tickets WHERE guild_id = '9530000000000000g1';
INSERT INTO public.discord_ticket_answers (ticket_id, label, value)
SELECT id, 'Your channel', 'sw530_opener' FROM public.discord_tickets WHERE guild_id = '9530000000000000g1';
INSERT INTO public.discord_ticket_members (ticket_id, discord_user_id, name, added_by_discord_user_id)
SELECT id, '953000000000000b1', 'sw530_friend', '953000000000000s1' FROM public.discord_tickets WHERE guild_id = '9530000000000000g1';

-- The files are never marked gone while the transcript is still there ---------------
SELECT throws_ok($$UPDATE public.discord_tickets SET transcript_files_purged_at = now()
  WHERE id = '53000000-0000-4000-8000-000000000101'$$, '23514', NULL,
  'a ticket whose transcript is not purged cannot have its files marked as deleted');

SELECT lives_ok('SELECT public.purge_old_discord_ticket_transcripts()', 'the purge runs');

-- 12 months after closing ----------------------------------------------------------
SELECT is((SELECT count(*)::int FROM public.discord_ticket_messages WHERE ticket_id = '53000000-0000-4000-8000-000000000101'), 0, 'the messages are gone');
SELECT is((SELECT count(*)::int FROM public.discord_ticket_events WHERE ticket_id = '53000000-0000-4000-8000-000000000101'), 0, 'the timeline is gone');
SELECT is((SELECT count(*)::int FROM public.discord_ticket_answers WHERE ticket_id = '53000000-0000-4000-8000-000000000101'), 0, 'the form answers are gone');
SELECT is((SELECT count(*)::int FROM public.discord_ticket_members WHERE ticket_id = '53000000-0000-4000-8000-000000000101'), 0, 'the added members are gone');
SELECT results_eq($$SELECT subject, description, references_message_url FROM public.discord_tickets WHERE id = '53000000-0000-4000-8000-000000000101'$$,
  $$VALUES ('Removed'::text, ''::text, NULL::text)$$, 'the subject, the description and the linked message are gone');
SELECT results_eq($$SELECT opener_discord_user_id, opener_name, opener_user_id, form_discord_user_id, form_user_id
  FROM public.discord_tickets WHERE id = '53000000-0000-4000-8000-000000000101'$$,
  $$VALUES ('deleted'::text, 'Removed'::text, NULL::uuid, NULL::text, NULL::uuid)$$, 'the opener is no longer named, and neither is whose form it was');
SELECT results_eq($$SELECT close_reason, feedback_comment, close_requested_by FROM public.discord_tickets WHERE id = '53000000-0000-4000-8000-000000000101'$$,
  $$VALUES (NULL::text, NULL::text, NULL::text)$$, 'the close reason, the feedback comment and who asked to close are gone');
SELECT isnt((SELECT transcript_purged_at FROM public.discord_tickets WHERE id = '53000000-0000-4000-8000-000000000101'), NULL, 'the purge is stamped');
SELECT is((SELECT transcript_files_purged_at FROM public.discord_tickets WHERE id = '53000000-0000-4000-8000-000000000101'), NULL,
  'the files are not marked as deleted by the purge itself');

-- What stays of a purged ticket ------------------------------------------------------
SELECT results_eq($$SELECT ticket_number, category, status::text, close_code, feedback_rating::int FROM public.discord_tickets
  WHERE id = '53000000-0000-4000-8000-000000000101'$$,
  $$VALUES (5301, 'general'::text, 'closed'::text, 'manual'::text, 4)$$, 'the number, category, how it closed and the rating stay');
SELECT results_eq($$SELECT claimed_by_discord_user_id, claimed_by_name, closed_by_discord_user_id, closed_by_name FROM public.discord_tickets
  WHERE id = '53000000-0000-4000-8000-000000000101'$$,
  $$VALUES ('953000000000000s1'::text, 'sw530_staff'::text, '953000000000000s1'::text, 'sw530_staff'::text)$$, 'the staff who handled it stay');
SELECT isnt((SELECT closed_at FROM public.discord_tickets WHERE id = '53000000-0000-4000-8000-000000000101'), NULL, 'the dates stay');

-- Inside the period, and open tickets ----------------------------------------------
SELECT results_eq($$SELECT right(t.id::text, 1), t.subject, t.description, t.opener_discord_user_id, t.opener_name, t.feedback_comment
  FROM public.discord_tickets t WHERE t.id IN ('53000000-0000-4000-8000-000000000102', '53000000-0000-4000-8000-000000000103') ORDER BY t.id$$,
  $$VALUES ('2'::text, 'My overlay is broken'::text, 'It shows my address'::text, '953000000000000a1'::text, 'sw530_opener'::text, 'Thanks, quick help'::text),
           ('3', 'My overlay is broken', 'It shows my address', '953000000000000a1', 'sw530_opener', 'Thanks, quick help')$$,
  'a ticket closed 11 months ago and an open ticket keep their text and their opener');
SELECT is((SELECT count(*)::int FROM public.discord_tickets WHERE guild_id = '9530000000000000g1' AND opener_user_id IS NOT NULL
    AND form_user_id IS NOT NULL AND form_discord_user_id = '953000000000000a1'), 2,
  'and their link to the account, for the form too');
SELECT is((SELECT count(*)::int FROM public.discord_ticket_messages m JOIN public.discord_tickets t ON t.id = m.ticket_id
  WHERE t.guild_id = '9530000000000000g1'), 2, 'their messages stay');
SELECT is((SELECT (SELECT count(*) FROM public.discord_ticket_events e WHERE e.ticket_id = t.id)
               + (SELECT count(*) FROM public.discord_ticket_answers a WHERE a.ticket_id = t.id)
               + (SELECT count(*) FROM public.discord_ticket_members m WHERE m.ticket_id = t.id)
           FROM public.discord_tickets t WHERE t.id = '53000000-0000-4000-8000-000000000102')::int, 3,
  'their timeline, answers and members stay');
SELECT is((SELECT count(*)::int FROM public.discord_tickets WHERE guild_id = '9530000000000000g1' AND transcript_purged_at IS NULL), 2,
  'they are not stamped as purged');

-- A second run and the file stamp ----------------------------------------------------
UPDATE public.discord_tickets SET transcript_purged_at = now() - interval '1 day' WHERE id = '53000000-0000-4000-8000-000000000101';
SELECT lives_ok('SELECT public.purge_old_discord_ticket_transcripts()', 'the purge runs again');
SELECT is((SELECT transcript_purged_at FROM public.discord_tickets WHERE id = '53000000-0000-4000-8000-000000000101'),
  now() - interval '1 day', 'a purged ticket is not purged twice');
SELECT lives_ok($$UPDATE public.discord_tickets SET transcript_files_purged_at = now()
  WHERE id = '53000000-0000-4000-8000-000000000101'$$, 'a purged ticket can have its files marked as deleted');

SELECT * FROM finish();
ROLLBACK;
