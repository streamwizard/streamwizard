-- A message when somebody boosts a streamer's Discord server, saved the same
-- way as the join and leave messages. It starts off. Only the service role
-- reads these settings (20270228100300), so new columns need no rights of their own.

ALTER TABLE public.discord_server_settings
  ADD COLUMN boost_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN boost_channel_id text CHECK (boost_channel_id ~ '^[0-9]{1,20}$'),
  ADD COLUMN boost_message jsonb CHECK (octet_length(boost_message::text) <= 65536);

-- The media page knows this place too. The rest is as it was (20270313120000).
CREATE OR REPLACE FUNCTION public.user_asset_uses(p_user_id uuid, p_asset_ids uuid[])
RETURNS TABLE (kind text, id uuid, name text, guild_id text, server_name text, asset_ids uuid[])
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- MATERIALIZED: the content is turned into text once, not once per file.
  WITH places AS MATERIALIZED (
    SELECT 'overlay' AS kind, s.id, s.name, NULL::text AS guild_id, NULL::text AS server_name, i.config::text AS content
    FROM public.overlay_scenes s
    JOIN public.overlay_items i ON i.scene_id = s.id
    WHERE s.user_id = p_user_id
    UNION ALL
    SELECT 'overlay', s.id, s.name, NULL, NULL, w.field_values::text
    FROM public.overlay_scenes s
    JOIN public.overlay_items i ON i.scene_id = s.id
    JOIN public.overlay_widget_instances w ON w.overlay_item_id = i.id
    WHERE s.user_id = p_user_id
    UNION ALL
    SELECT 'widget', w.id, w.name, NULL, NULL,
      concat_ws(' ', w.html, w.js, w.extra_css, w.fields::text, w.preview_url)
    FROM public.overlay_widgets w
    WHERE w.user_id = p_user_id
    UNION ALL
    SELECT 'workflow', w.id, w.name, NULL, NULL, r.definition::text
    FROM public.workflows w
    JOIN public.workflow_revisions r ON r.workflow_id = w.id AND r.version = w.current_version
    WHERE w.user_id = p_user_id
    UNION ALL
    SELECT 'discord_message', m.id, m.name, d.guild_id, d.name, concat_ws(' ', m.draft::text, m.published::text)
    FROM public.discord_servers d
    JOIN public.discord_built_messages m ON m.guild_id = d.guild_id
    WHERE d.user_id = p_user_id
    UNION ALL
    SELECT 'discord_welcome', NULL, NULL, d.guild_id, d.name, s.welcome_message::text
    FROM public.discord_servers d
    JOIN public.discord_server_settings s ON s.guild_id = d.guild_id
    WHERE d.user_id = p_user_id
    UNION ALL
    SELECT 'discord_leave', NULL, NULL, d.guild_id, d.name, s.leave_message::text
    FROM public.discord_servers d
    JOIN public.discord_server_settings s ON s.guild_id = d.guild_id
    WHERE d.user_id = p_user_id
    UNION ALL
    SELECT 'discord_boost', NULL, NULL, d.guild_id, d.name, s.boost_message::text
    FROM public.discord_servers d
    JOIN public.discord_server_settings s ON s.guild_id = d.guild_id
    WHERE d.user_id = p_user_id
    UNION ALL
    SELECT 'discord_tickets', NULL, NULL, d.guild_id, d.name, p.panel::text
    FROM public.discord_servers d
    JOIN public.discord_ticket_panels p ON p.guild_id = d.guild_id
    WHERE d.user_id = p_user_id
    UNION ALL
    SELECT 'discord_tickets', NULL, NULL, d.guild_id, d.name, concat_ws(' ', t.panel::text, t.messages::text)
    FROM public.discord_servers d
    JOIN public.discord_ticket_settings t ON t.guild_id = d.guild_id
    WHERE d.user_id = p_user_id
    UNION ALL
    SELECT 'discord_tickets', NULL, NULL, d.guild_id, d.name, c.opening_message::text
    FROM public.discord_servers d
    JOIN public.discord_ticket_categories c ON c.guild_id = d.guild_id
    WHERE d.user_id = p_user_id AND c.archived_at IS NULL
  )
  SELECT p.kind, p.id, p.name, p.guild_id, p.server_name, array_agg(DISTINCT a.id)
  FROM places p
  JOIN unnest(p_asset_ids) AS a(id) ON strpos(p.content, '/' || a.id::text || '/') > 0
  GROUP BY p.kind, p.id, p.name, p.guild_id, p.server_name
  ORDER BY p.kind, lower(p.name), p.id, p.guild_id;
$$;
