-- Saving ticket settings so that two saves at the same moment can't mix, and
-- what the reminder in a quiet ticket promised. For every server with tickets,
-- StreamWizard's own too.

SET lock_timeout = '10s';

ALTER TABLE public.discord_tickets ADD COLUMN stale_closes_at timestamptz;
COMMENT ON COLUMN public.discord_tickets.stale_closes_at IS
  'When the ticket closes by itself, as the reminder of stale_warned_at said. Null when it didn''t say. Means nothing once stale_warned_at is empty again';

-- What the reminders of the tickets that are open now said is in the timeline,
-- written right after the reminder. One without that line was never posted, or
-- not for sure: it counts for nothing (a minute for clocks that differ).
-- That isn't a change to the ticket, so updated_at stays as it is.
ALTER TABLE public.discord_tickets DISABLE TRIGGER discord_tickets_updated_at;
UPDATE public.discord_tickets t
SET stale_closes_at = t.stale_warned_at + make_interval(hours => (
  SELECT (e.detail ->> 'auto_close_hours')::integer
  FROM public.discord_ticket_events e
  WHERE e.ticket_id = t.id AND e.type = 'stale_warned' AND e.created_at > t.stale_warned_at - interval '1 minute'
  ORDER BY e.created_at DESC
  LIMIT 1))
WHERE t.status = 'open' AND t.stale_warned_at IS NOT NULL;
ALTER TABLE public.discord_tickets ENABLE TRIGGER discord_tickets_updated_at;

RESET lock_timeout;

-- Saves a ticket category together with the questions of its form, and answers
-- with its id. Null: this server has no such category (any more).
--
-- The category's row is held until it is done, so of two saves at the same
-- moment the second waits, and then replaces what the first one saved.
--
-- p_values: the columns to change, by name. The others stay as they are. A new
-- category (no p_category_id) needs slug, name and position.
-- p_fields: every question of the form, as rows of discord_ticket_form_fields.
-- One with an id is changed in place and keeps its kind, so old answers stay
-- linked to it. A saved one that isn't in here goes. An id that isn't in this
-- form (any more) refuses the whole save: isTicketFormChangedError() in
-- packages/supabase knows it by the message, so change both together.
CREATE FUNCTION public.save_discord_ticket_category(
  p_guild_id text,
  p_values jsonb,
  p_fields jsonb,
  p_category_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_category public.discord_ticket_categories;
  v_fields public.discord_ticket_form_fields[];
BEGIN
  IF p_category_id IS NULL THEN
    INSERT INTO public.discord_ticket_categories (guild_id, slug, name, position)
    VALUES (p_guild_id, p_values ->> 'slug', p_values ->> 'name', (p_values ->> 'position')::integer)
    RETURNING * INTO v_category;
  ELSE
    SELECT * INTO v_category FROM public.discord_ticket_categories c
    WHERE c.id = p_category_id AND c.guild_id = p_guild_id
    FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
  END IF;

  IF p_values <> '{}'::jsonb THEN
    v_category := jsonb_populate_record(v_category, p_values);
    UPDATE public.discord_ticket_categories c
    SET name = v_category.name,
        description = v_category.description,
        emoji = v_category.emoji,
        enabled = v_category.enabled,
        discord_category_id = v_category.discord_category_id,
        opening_message = v_category.opening_message,
        staff_role_ids = v_category.staff_role_ids,
        ping_role_ids = v_category.ping_role_ids,
        required_role_ids = v_category.required_role_ids,
        member_limit = v_category.member_limit,
        total_limit = v_category.total_limit,
        cooldown_seconds = v_category.cooldown_seconds,
        slowmode_seconds = v_category.slowmode_seconds,
        claiming_enabled = v_category.claiming_enabled,
        feedback_enabled = v_category.feedback_enabled,
        channel_name_template = v_category.channel_name_template
    WHERE c.id = v_category.id;
  END IF;

  v_fields := ARRAY(SELECT f FROM jsonb_populate_recordset(NULL::public.discord_ticket_form_fields, p_fields) f);

  IF EXISTS (
    SELECT 1 FROM unnest(v_fields) n
    WHERE n.id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.discord_ticket_form_fields f WHERE f.id = n.id AND f.category_id = v_category.id)
  ) THEN
    RAISE EXCEPTION 'discord ticket form changed' USING ERRCODE = 'no_data_found';
  END IF;

  -- Taken out first: a form holds one subject and one description, and a new one can take the place of an old one.
  DELETE FROM public.discord_ticket_form_fields f
  WHERE f.category_id = v_category.id AND NOT EXISTS (SELECT 1 FROM unnest(v_fields) n WHERE n.id = f.id);

  UPDATE public.discord_ticket_form_fields f
  SET label = n.label, placeholder = n.placeholder, style = n.style, required = n.required,
      min_length = n.min_length, max_length = n.max_length, min_files = n.min_files, max_files = n.max_files,
      options = n.options, position = n.position
  FROM unnest(v_fields) n
  WHERE f.id = n.id;

  INSERT INTO public.discord_ticket_form_fields
    (category_id, kind, label, placeholder, style, required, min_length, max_length, min_files, max_files, options, position)
  SELECT v_category.id, n.kind, n.label, n.placeholder, n.style, n.required,
         n.min_length, n.max_length, n.min_files, n.max_files, n.options, n.position
  FROM unnest(v_fields) n
  WHERE n.id IS NULL;

  RETURN v_category.id;
END;
$$;
REVOKE ALL ON FUNCTION public.save_discord_ticket_category(text, jsonb, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_discord_ticket_category(text, jsonb, jsonb, uuid) TO service_role;

-- Changes only these texts of a server's tickets, by their key in
-- discord_ticket_settings.messages. Two forms each hold some of them, so
-- neither may write the whole list. Null: the bot's own text again.
CREATE FUNCTION public.set_discord_ticket_messages(p_guild_id text, p_messages jsonb)
RETURNS void
LANGUAGE sql
SET search_path = ''
AS $$
  INSERT INTO public.discord_ticket_settings AS s (guild_id, messages)
  VALUES (p_guild_id, jsonb_strip_nulls(p_messages))
  ON CONFLICT (guild_id) DO UPDATE SET messages = jsonb_strip_nulls(s.messages || p_messages);
$$;
REVOKE ALL ON FUNCTION public.set_discord_ticket_messages(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_discord_ticket_messages(text, jsonb) TO service_role;
