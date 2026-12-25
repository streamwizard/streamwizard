-- Saving a ticket category with its questions, and the texts of tickets
-- (20270228105100): each in one go, and only for the bot and our own servers.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pgrowlocks WITH SCHEMA extensions;
SELECT plan(23);

-- Access ---------------------------------------------------------------------
SELECT is_empty($$SELECT r || ' ' || f FROM unnest(ARRAY['anon', 'authenticated']) r,
    unnest(ARRAY['public.save_discord_ticket_category(text, jsonb, jsonb, uuid)', 'public.set_discord_ticket_messages(text, jsonb)']) f
  WHERE has_function_privilege(r, f, 'EXECUTE')$$, 'only our own servers can save tickets');

CREATE FUNCTION pg_temp.question(p_label text, p_position integer, p_kind text DEFAULT 'text', p_id uuid DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('id', p_id, 'kind', p_kind, 'label', p_label, 'placeholder', '', 'style', 'short', 'required', true,
    'min_length', NULL, 'max_length', 200, 'min_files', NULL, 'max_files', NULL, 'options', '[]'::jsonb, 'position', p_position)
$$;
CREATE FUNCTION pg_temp.category(p_slug text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM public.discord_ticket_categories WHERE guild_id = '988000000000000001' AND slug = p_slug
$$;
CREATE FUNCTION pg_temp.form(p_slug text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(kind || ':' || label, ', ' ORDER BY position) FROM public.discord_ticket_form_fields WHERE category_id = pg_temp.category(p_slug)
$$;
CREATE FUNCTION pg_temp.field(p_label text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM public.discord_ticket_form_fields WHERE label = p_label
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;
SET LOCAL ROLE service_role;

-- A new category -------------------------------------------------------------
SELECT isnt(public.save_discord_ticket_category('988000000000000001',
  '{"slug": "prize", "name": "Prize", "position": 3, "cooldown_seconds": 60, "ping_role_ids": ["1", "2"], "opening_message": {"elements": []}}',
  jsonb_build_array(pg_temp.question('Title', 0, 'subject'), pg_temp.question('More', 1, 'description'), pg_temp.question('Which', 2))),
  NULL, 'a new category gives its id');
SELECT results_eq($$SELECT name, position, cooldown_seconds, ping_role_ids, opening_message, claiming_enabled, channel_name_template
    FROM public.discord_ticket_categories WHERE id = pg_temp.category('prize')$$,
  $$VALUES ('Prize', 3, 60, ARRAY['1', '2'], '{"elements": []}'::jsonb, true, 'ticket-[ticket.number]')$$,
  'with what was given, and the usual for the rest');
SELECT is(pg_temp.form('prize'), 'subject:Title, description:More, text:Which', 'and its questions in their order');
SELECT throws_ok($$SELECT public.save_discord_ticket_category('988000000000000001', '{"slug": "half", "name": "Half", "position": 4}',
    jsonb_build_array(pg_temp.question('', 0)))$$, '23514', NULL, 'a question that can''t be saved is refused');
SELECT is(pg_temp.category('half'), NULL, 'and leaves no category without its questions');

-- One that is there ----------------------------------------------------------
SELECT pg_temp.field('Title') AS title, pg_temp.field('Which') AS which \gset
SELECT is(public.save_discord_ticket_category('988000000000000001', '{"name": "Prizes", "opening_message": null, "slug": "other", "guild_id": "1"}',
    jsonb_build_array(pg_temp.question('Which one', 0, 'text', :'which'), pg_temp.question('Text', 1, 'description'), pg_temp.question('Name', 2, 'text', :'title')),
    pg_temp.category('prize')),
  pg_temp.category('prize'), 'a saved one keeps its id, its server and its slug');
SELECT results_eq($$SELECT name, cooldown_seconds, opening_message FROM public.discord_ticket_categories WHERE id = pg_temp.category('prize')$$,
  $$VALUES ('Prizes', 60, NULL::jsonb)$$, 'only what was given changes');
SELECT is(pg_temp.form('prize'), 'text:Which one, description:Text, subject:Name', 'a question that was saved keeps its kind, a new one can take the place of one that goes');
SELECT is(pg_temp.field('Which one'), :'which', 'and stays the same question, so old answers belong to it');

-- Only the questions, as StreamWizard's own staff saves them.
SELECT isnt(public.save_discord_ticket_category('988000000000000001', '{}', jsonb_build_array(pg_temp.question('Only', 0)), pg_temp.category('prize')),
  NULL, 'the questions can be saved by themselves');
SELECT is(pg_temp.form('prize'), 'text:Only', 'and are the only ones after it');
RESET ROLE;
INSERT INTO public.discord_ticket_categories (guild_id, slug, name) VALUES ('988000000000000001', 'held', 'Held');
SELECT public.save_discord_ticket_category('988000000000000001', '{}', jsonb_build_array(pg_temp.question('Held', 0)), pg_temp.category('held')) \gset ignored_
SELECT ok('For No Key Update' = ANY (l.modes), 'the category is held meanwhile, so a second save waits for the first')
FROM extensions.pgrowlocks('public.discord_ticket_categories') l
JOIN public.discord_ticket_categories c ON c.ctid = l.locked_row WHERE c.id = pg_temp.category('held');
SET LOCAL ROLE service_role;

-- Refused as a whole ---------------------------------------------------------
SELECT throws_ok(format($$SELECT public.save_discord_ticket_category('988000000000000001', '{"name": "Lost"}',
    jsonb_build_array(pg_temp.question('New', 0), pg_temp.question('Gone', 1, 'text', %L)), pg_temp.category('prize'))$$, :'which'),
  'P0002', 'discord ticket form changed', 'a question somebody else took out is refused');
SELECT is((SELECT name FROM public.discord_ticket_categories WHERE id = pg_temp.category('prize')) || ' ' || pg_temp.form('prize'), 'Prizes text:Only', 'and nothing else is saved then');
SELECT is(public.save_discord_ticket_category('988000000000000002', '{"name": "Mine"}', '[]', pg_temp.category('prize')), NULL, 'a category of another server isn''t found');
SELECT is((SELECT name FROM public.discord_ticket_categories WHERE id = pg_temp.category('prize')) || ' ' || pg_temp.form('prize'), 'Prizes text:Only', 'and stays as it is');

-- Texts ----------------------------------------------------------------------
SELECT lives_ok($$SELECT public.set_discord_ticket_messages('988000000000000001', '{"closeDm": "Bye", "closed": null}')$$, 'texts can be the first thing a server saves');
SELECT is((SELECT messages FROM public.discord_ticket_settings WHERE guild_id = '988000000000000001'), '{"closeDm": "Bye"}', 'a text that goes back to the bot''s own isn''t kept');
SELECT public.set_discord_ticket_messages('988000000000000001', '{"workingHoursNotice": "Asleep"}') \gset ignored_
SELECT is((SELECT messages FROM public.discord_ticket_settings WHERE guild_id = '988000000000000001'), '{"closeDm": "Bye", "workingHoursNotice": "Asleep"}', 'other texts stay');
SELECT public.set_discord_ticket_messages('988000000000000001', '{"closeDm": null}') \gset ignored_
SELECT is((SELECT messages FROM public.discord_ticket_settings WHERE guild_id = '988000000000000001'), '{"workingHoursNotice": "Asleep"}', 'and only the one that is emptied goes');

-- What a reminder said ---------------------------------------------------------
SELECT col_is_null('public', 'discord_tickets', 'stale_closes_at', 'a reminder doesn''t have to say that the ticket closes');
SELECT col_type_is('public', 'discord_tickets', 'stale_closes_at', 'timestamp with time zone', 'and says when');

RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
