-- Whose form a ticket holds (20270227104200). A ticket can be handed to another
-- member: the form (subject, description, answers, files) stays of the person
-- the ticket was opened for, and the rest is the new opener's. Each of them
-- deletes only what is theirs, whichever of their two Discord accounts it is.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(42);

-- Access --------------------------------------------------------------------------------
SELECT ok(has_function_privilege('service_role', 'public.anonymise_discord_tickets(text[])', 'EXECUTE'), 'our own servers can take somebody out of the tickets');
SELECT is_empty($$SELECT r || ' ' || f FROM unnest(ARRAY['anon', 'authenticated']) r,
    unnest(ARRAY['public.anonymise_discord_tickets(text[])', 'public.is_ticket_form_post(jsonb, jsonb)', 'public.set_ticket_form_owner()']) f
  WHERE has_function_privilege(r, f, 'EXECUTE')$$, 'and nobody else');

-- Ticket n is opened by a<n> (Discord ...1<n>) and handed to b<n> (...2<n>).
--   1: the first opener goes. 2: the new one goes. 3 and 4: both go, in either order.
--   5: one account, which opened it with one Discord account and got it with the other.
--   6: staff gave it another subject after it was handed over; the new one goes.
--   7: it was handed on to b8 since; the one in between goes. Later b8 too, with a subject from their time.
--   9: b2's own, never handed over.
CREATE FUNCTION pg_temp.account(p text) RETURNS uuid LANGUAGE sql AS $$SELECT ('5d870000-0000-4000-8000-0000000000' || p)::uuid$$;
CREATE FUNCTION pg_temp.ticket(n int) RETURNS uuid LANGUAGE sql AS $$SELECT ('5d870000-0000-4000-8000-00000000010' || n)::uuid$$;
CREATE TEMP TABLE people AS
  SELECT 'a' || n AS name, '98700000000000001' || n AS id FROM generate_series(1, 7) n
  UNION ALL SELECT 'b' || n, '98700000000000002' || n FROM generate_series(1, 8) n;
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
  SELECT pg_temp.account(name), 'form-' || name || '@test.local', '{"provider":"twitch"}', jsonb_build_object('provider_id', 'swtest-987' || name, 'nickname', 'form_' || name)
  FROM people WHERE name <> 'b5';
-- a1 and b2 use the Discord account that is linked to their Twitch account; another one is on their profile.
INSERT INTO public.integrations_discord (user_id, discord_user_id, discord_username)
  SELECT pg_temp.account(name), CASE WHEN name IN ('a1', 'b2') THEN '9' || id ELSE id END, name FROM people WHERE name <> 'b5';
SELECT count(public.link_discord_viewer(id, 'swtest-987' || CASE name WHEN 'b5' THEN 'a5' ELSE name END, name, name))
  FROM people WHERE name IN ('a1', 'b2', 'b5') \gset ignored_

INSERT INTO public.discord_ticket_categories (guild_id, slug, name) VALUES ('987000000000000081', 'formowner', 'General');
INSERT INTO public.discord_tickets (id, guild_id, ticket_number, channel_id, opener_discord_user_id, opener_name, opener_user_id,
    subject, description, references_message_url, category)
  SELECT pg_temp.ticket(n), '987000000000000081', n, 'form-owner-' || n, p.id, p.name, CASE WHEN n <> 5 THEN pg_temp.account(p.name) END,
    'Subject ' || p.name, 'Text ' || p.name, 'https://discord.test/' || p.name, 'formowner'
  FROM (SELECT n, 'a' || n AS name FROM generate_series(1, 7) n UNION ALL SELECT 9, 'b2') t(n, name) JOIN people p USING (name);

SELECT results_eq($$SELECT right(id::text, 1), form_discord_user_id = opener_discord_user_id, form_user_id IS NOT DISTINCT FROM opener_user_id
    FROM public.discord_tickets WHERE category = 'formowner' AND ticket_number IN (1, 5) ORDER BY 1$$,
  $$VALUES ('1', true, true), ('5', true, true)$$, 'a new ticket''s form is the opener''s, with their account when it is known');

-- The card with the first ten files, a post with one more, and what else the bot said.
INSERT INTO public.discord_ticket_messages (ticket_id, message_id, author_discord_id, author_name, author_is_bot, content, embeds, attachments, created_at)
  SELECT t.id, 'form-' || t.ticket_number || '-' || m.kind, '987000000000000080', 'Bot', true, m.content, m.embeds, m.attachments, now()
  FROM public.discord_tickets t, LATERAL (VALUES
    ('0', 'Hi ' || t.opener_name, '[{"title":"Welcome"}]'::jsonb, '[]'::jsonb),
    ('card', '<@' || t.opener_discord_user_id || '>', jsonb_build_array('{"title":"Hello"}'::jsonb,
      jsonb_build_object('author', '{"name":"Ticket #0001"}'::jsonb, 'title', t.subject, 'description', t.description)), '[{"name":"card.png","r2_key":"card"}]'::jsonb),
    ('files', '', '[]', '[{"name":"more.png","r2_key":"more"}]')) m(kind, content, embeds, attachments)
  WHERE t.category = 'formowner';
INSERT INTO public.discord_ticket_answers (ticket_id, label, value)
  SELECT id, 'Question', 'Answer ' || opener_name FROM public.discord_tickets WHERE category = 'formowner';
INSERT INTO public.discord_ticket_events (ticket_id, type, actor_discord_id, actor_name, detail, created_at)
  SELECT id, 'renamed', '987000000000000070', 'Staff', jsonb_build_object('from', 'First ' || opener_name, 'to', subject), now() - interval '2 hours'
  FROM public.discord_tickets WHERE category = 'formowner';
INSERT INTO public.platform_events (event_type, payload)
  SELECT 'ticket.opened', jsonb_build_object('ticket_id', id, 'discord_user_id', opener_discord_user_id, 'subject', subject)
  FROM public.discord_tickets WHERE category = 'formowner';

-- The handover, as the bot does it, and what the new opener adds.
CREATE FUNCTION pg_temp.hand_over(n int, p_to text, p_at timestamptz) RETURNS void LANGUAGE sql AS $$
  UPDATE public.discord_tickets t SET opener_discord_user_id = p.id, opener_name = p.name, opener_user_id = CASE WHEN p.name <> 'b5' THEN pg_temp.account(p.name) END
    FROM people p WHERE t.id = pg_temp.ticket(n) AND p.name = p_to;
  INSERT INTO public.discord_ticket_events (ticket_id, type, actor_discord_id, actor_name, target_discord_id, target_name, created_at)
    SELECT pg_temp.ticket(n), 'transferred', '987000000000000070', 'Staff', id, name, p_at FROM people WHERE name = p_to;
  INSERT INTO public.discord_ticket_messages (ticket_id, message_id, author_discord_id, author_name, author_is_bot, content, created_at)
    SELECT pg_temp.ticket(n), 'handed-' || n || p_to, '987000000000000080', 'Bot', true, 'Staff handed this ticket to <@' || id || '>.', p_at FROM people WHERE name = p_to;
$$;
SELECT count(pg_temp.hand_over(n, 'b' || n, now() - interval '1 hour')) FROM generate_series(1, 7) n \gset ignored_
SELECT pg_temp.hand_over(7, 'b8', now() - interval '30 minutes') \gset ignored_
UPDATE public.discord_tickets SET subject = 'About b6' WHERE id = pg_temp.ticket(6);
UPDATE public.discord_ticket_messages SET embeds = jsonb_set(embeds, '{1,title}', '"About b6"') WHERE message_id = 'form-6-card';
INSERT INTO public.discord_ticket_events (ticket_id, type, actor_discord_id, actor_name, detail)
  VALUES (pg_temp.ticket(6), 'renamed', '987000000000000070', 'Staff', '{"from":"Subject a6","to":"About b6"}');
UPDATE public.discord_tickets SET status = 'closed', close_reason = 'Solved', feedback_rating = 5, feedback_comment = 'Thanks from ' || opener_name WHERE category = 'formowner';
INSERT INTO public.discord_ticket_events (ticket_id, type, actor_discord_id, actor_name, detail)
  SELECT id, 'feedback_submitted', opener_discord_user_id, opener_name, jsonb_build_object('rating', 5, 'comment', feedback_comment) FROM public.discord_tickets WHERE category = 'formowner';
INSERT INTO public.platform_events (event_type, payload)
  SELECT 'ticket.closed', jsonb_build_object('ticket_id', id, 'discord_user_id', opener_discord_user_id, 'subject', subject) FROM public.discord_tickets WHERE category = 'formowner';
INSERT INTO public.discord_ticket_messages (ticket_id, message_id, author_discord_id, author_name, author_is_bot, content, embeds, attachments, created_at)
  SELECT pg_temp.ticket(right(name, 1)::int), 'post-' || name, id, name, false, 'Post of ' || name, '[]'::jsonb, '[{"name":"post.png","r2_key":"post"}]'::jsonb, now() FROM people WHERE name <> 'b8'
  UNION ALL
  SELECT pg_temp.ticket(n), 'reply-' || n, '987000000000000080', 'Bot', true, '', '[{"author":{"name":"Staff (via dashboard)"},"description":"Staff answer"}]', '[]', now() FROM generate_series(1, 7) n;

SELECT results_eq($$SELECT opener_name, form_discord_user_id, form_user_id FROM public.discord_tickets WHERE id = pg_temp.ticket(1)$$,
  $$VALUES ('b1', '987000000000000011', pg_temp.account('a1'))$$, 'after the ticket is handed over the form is still the first opener''s');

-- What there is to read of the form, and of the opener.
CREATE FUNCTION pg_temp.form(n int) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' | ', t.subject, t.description, t.references_message_url,
    (SELECT string_agg(a.value, ', ') FROM public.discord_ticket_answers a WHERE a.ticket_id = t.id),
    (SELECT string_agg(concat_ws(' ', nullif(m.content, ''), m.embeds->-1->>'title', m.embeds->-1->>'description', m.attachments->0->>'name'), ', ' ORDER BY m.message_id)
     FROM public.discord_ticket_messages m WHERE m.message_id IN ('form-' || n || '-card', 'form-' || n || '-files')))
  FROM public.discord_tickets t WHERE t.id = pg_temp.ticket(n)
$$;
CREATE FUNCTION pg_temp.post(p_name text) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ', author_name, author_discord_id, content, attachments->0->>'name') FROM public.discord_ticket_messages WHERE message_id = 'post-' || p_name
$$;
CREATE FUNCTION pg_temp.opener(n int) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' | ', t.opener_name, t.opener_discord_user_id, t.feedback_comment, e.detail->>'comment')
  FROM public.discord_tickets t JOIN public.discord_ticket_events e ON e.ticket_id = t.id AND e.type = 'feedback_submitted'
  WHERE t.id = pg_temp.ticket(n)
$$;
-- Every ticket table that names this Discord account.
CREATE FUNCTION pg_temp.ticket_tables_with(p_name text) RETURNS SETOF text LANGUAGE plpgsql AS $$
DECLARE
  v_table regclass;
  v_found boolean;
BEGIN
  FOR v_table IN SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname LIKE 'discord_ticket%' LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s t WHERE t::text LIKE ''%%'' || (SELECT id FROM people WHERE name = $1) || ''%%'')', v_table) INTO v_found USING p_name;
    IF v_found THEN RETURN NEXT v_table::text; END IF;
  END LOOP;
END $$;
GRANT SELECT ON people TO service_role;
CREATE TEMP TABLE before AS SELECT n, pg_temp.form(n) AS form, pg_temp.opener(n) AS opener FROM unnest(ARRAY[1, 2, 3, 4, 5, 6, 7, 9]) n;
SELECT is((SELECT form FROM before WHERE n = 2),
  'Subject a2 | Text a2 | https://discord.test/a2 | Answer a2 | <@987000000000000012> Subject a2 Text a2 card.png, more.png', 'the form is in all these places');

CREATE FUNCTION pg_temp.forget(p_name text) RETURNS boolean LANGUAGE sql AS $$
  SELECT public.delete_user_data_by_user_id(pg_temp.account(p_name)) IS NOT NULL
$$;

-- The first opener goes -------------------------------------------------------------------
SELECT ok(pg_temp.forget('a1'), 'the first opener deletes their account');
SELECT is(pg_temp.form(1), 'Removed |  | , ', 'the form is gone, with its answers and files');
SELECT is(pg_temp.post('a1'), 'Deleted user ', 'and what they posted');
SELECT is(pg_temp.opener(1), (SELECT opener FROM before WHERE n = 1), 'the ticket still belongs to the new opener, with their feedback');
SELECT is(pg_temp.post('b1'), 'b1 987000000000000021 Post of b1 post.png', 'whose posts and files stay');
SELECT is((SELECT embeds->0->>'description' FROM public.discord_ticket_messages WHERE message_id = 'reply-1'), 'Staff answer', 'and so does what staff wrote');
SELECT is_empty($$SELECT pg_temp.ticket_tables_with('a1')$$, 'no ticket names the first opener');
SELECT is_empty($$SELECT payload FROM public.platform_events WHERE payload->>'ticket_id' = pg_temp.ticket(1)::text AND payload ? 'subject'$$,
  'the event log has their subject nowhere, also not where the ticket was closed');
SELECT results_eq($$SELECT form_discord_user_id, form_user_id FROM public.discord_tickets WHERE id = pg_temp.ticket(1)$$, $$VALUES (NULL::text, NULL::uuid)$$,
  'the form is nobody''s any more');

-- The new opener goes ----------------------------------------------------------------------
SELECT ok(pg_temp.forget('b2'), 'the new opener deletes their account');
SELECT is(pg_temp.form(2), (SELECT form FROM before WHERE n = 2), 'the form of the first opener is all there, with its answers and files');
SELECT is(pg_temp.post('a2'), 'a2 987000000000000012 Post of a2 post.png', 'and so is what they posted');
SELECT is(pg_temp.opener(2), 'Deleted user | deleted', 'the ticket has no opener and no feedback comment');
SELECT is(pg_temp.post('b2'), 'Deleted user ', 'the new opener''s posts are gone');
SELECT is_empty($$SELECT pg_temp.ticket_tables_with('b2')$$, 'no ticket names them');
SELECT is(pg_temp.form(9), 'Removed |  | , ', 'the form of a ticket they opened themselves is gone');
SELECT is((SELECT detail->>'to' FROM public.discord_ticket_events WHERE ticket_id = pg_temp.ticket(2) AND type = 'renamed'), 'Subject a2',
  'a subject from before the handover stays in the timeline');

-- Both go, in either order --------------------------------------------------------------------
SELECT ok(pg_temp.forget('a3') AND pg_temp.forget('b3') AND pg_temp.forget('b4') AND pg_temp.forget('a4'), 'both openers of two tickets delete their accounts');
SELECT results_eq($$SELECT pg_temp.form(n), pg_temp.opener(n), pg_temp.post('a' || n), pg_temp.post('b' || n) FROM unnest(ARRAY[3, 4]) n$$,
  $$VALUES ('Removed |  | , ', 'Deleted user | deleted', 'Deleted user ', 'Deleted user '), ('Removed |  | , ', 'Deleted user | deleted', 'Deleted user ', 'Deleted user ')$$,
  'nothing of either is left, whoever goes first');
SELECT is_empty($$SELECT pg_temp.ticket_tables_with(name) FROM people WHERE name IN ('a3', 'b3', 'a4', 'b4')$$, 'and no ticket names them');
SELECT is((SELECT count(*)::int FROM public.discord_ticket_messages WHERE message_id IN ('reply-3', 'reply-4') AND embeds->0->>'description' = 'Staff answer'), 2,
  'what staff wrote stays');

-- One account on both sides -----------------------------------------------------------------------
SELECT ok(pg_temp.forget('a5'), 'somebody who has a ticket from their other Discord account deletes their account');
SELECT is(pg_temp.form(5), 'Removed |  | , ', 'the form is gone');
SELECT is(pg_temp.opener(5), 'Deleted user | deleted', 'and the opener');
SELECT is_empty($$SELECT pg_temp.ticket_tables_with(name) FROM people WHERE name IN ('a5', 'b5')$$, 'no ticket names either Discord account');

-- Another subject since the handover -----------------------------------------------------------------
SELECT ok(pg_temp.forget('b6'), 'the new opener of a ticket that got another subject deletes their account');
SELECT is(pg_temp.form(6), replace((SELECT form FROM before WHERE n = 6), 'About b6', 'Removed'), 'that subject is gone, on the card too, and the rest of the form stays');
SELECT is_empty($$SELECT detail FROM public.discord_ticket_events WHERE ticket_id = pg_temp.ticket(6) AND detail::text LIKE '%b6%'$$, 'and it isn''t in the timeline');

-- Somebody in between -----------------------------------------------------------------------------------
SELECT ok(pg_temp.forget('b7'), 'somebody who handed the ticket on deletes their account');
SELECT results_eq($$SELECT pg_temp.form(7), pg_temp.opener(7)$$, $$SELECT form, opener FROM before WHERE n = 7$$, 'the form and the opener stay');
SELECT is_empty($$SELECT pg_temp.ticket_tables_with('b7')$$, 'and no ticket names them');

-- Another subject while they had it, and handed on since ------------------------------------------------
CREATE FUNCTION pg_temp.rename(n int, p_to text, p_at timestamptz) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.discord_ticket_events (ticket_id, type, actor_discord_id, actor_name, detail, created_at)
    SELECT id, 'renamed', '987000000000000070', 'Staff', jsonb_build_object('from', subject, 'to', p_to), p_at FROM public.discord_tickets WHERE id = pg_temp.ticket(n);
  UPDATE public.discord_tickets SET subject = p_to WHERE id = pg_temp.ticket(n);
  UPDATE public.discord_ticket_messages SET embeds = jsonb_set(embeds, '{1,title}', to_jsonb(p_to)) WHERE message_id = 'form-' || n || '-card';
$$;
SELECT pg_temp.rename(7, 'About b8', now() - interval '20 minutes') \gset ignored_
SELECT pg_temp.hand_over(7, 'a2', now() - interval '10 minutes') \gset ignored_
INSERT INTO public.platform_events (event_type, payload)
  SELECT 'ticket.updated', jsonb_build_object('ticket_id', id, 'discord_user_id', opener_discord_user_id, 'subject', subject) FROM public.discord_tickets WHERE id = pg_temp.ticket(7);
SELECT pg_temp.hand_over(2, 'b1', now() - interval '40 minutes') \gset ignored_
SELECT pg_temp.rename(2, 'About b1', now() - interval '30 minutes') \gset ignored_
SELECT pg_temp.hand_over(2, 'a6', now() - interval '20 minutes') \gset ignored_
SELECT pg_temp.rename(2, 'About a6', now() - interval '10 minutes') \gset ignored_
SELECT ok(pg_temp.forget('b8') AND pg_temp.forget('b1'), 'two people who handed on a ticket that got another subject while they had it delete their accounts');
SELECT is(pg_temp.form(7), replace((SELECT form FROM before WHERE n = 7), 'Subject a7', 'Removed'), 'that subject is gone, on the card too, and the rest of the form stays');
SELECT is((SELECT opener_name FROM public.discord_tickets WHERE id = pg_temp.ticket(7)), 'a2', 'and so does the opener');
SELECT is(pg_temp.form(2), replace((SELECT form FROM before WHERE n = 2), 'Subject a2', 'About a6'), 'a subject the ticket got after them stays');
SELECT is_empty($$SELECT detail FROM public.discord_ticket_events WHERE ticket_id IN (pg_temp.ticket(2), pg_temp.ticket(7)) AND detail::text ~ 'About b[18]'$$, 'the timeline has their subjects nowhere');
SELECT is_empty($$SELECT payload FROM public.platform_events WHERE payload::text LIKE '%About b8%'$$, 'and neither has the event log');

SELECT * FROM finish();
ROLLBACK;
