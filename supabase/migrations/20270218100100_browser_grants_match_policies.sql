-- For `authenticated`, a table's grants and its row policies now cover the
-- same actions: a grant is there only where a policy lets rows through, and a
-- policy only where the action is granted.
--
-- Every table in public has row-level security on, so a write that no policy
-- covers already reached no rows; these grants were never what decided an
-- outcome. Every write to the tables below comes from a server holding the
-- service role (rest-api, the bots, alert-worker, web-admin's admin client) or
-- from a security definer function; no browser or user-session path writes
-- them. clip_folder_junction keeps insert and delete and pending_clips keeps
-- insert, which the dashboard uses with the user's session.
-- broadcaster_live_status is not part of this change.
--
-- 1. `authenticated` loses MAINTAIN on every table.
-- 2. `authenticated` loses insert, update or delete where no policy covers it.
-- 3. Policies for an action that is not granted are removed or narrowed to
--    SELECT, and system_events loses three write policies that named the
--    service role, which row-level security does not apply to.
--
-- Changes grants and policies only; no rows are read or written.

SET lock_timeout = '10s';

-- 1. MAINTAIN -------------------------------------------------------------------

DO $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_catalog.pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
    ORDER BY c.relname
  LOOP
    EXECUTE format('REVOKE MAINTAIN ON TABLE public.%I FROM authenticated', t.relname);
  END LOOP;
END $$;

-- 2. Writes no policy covers ------------------------------------------------------

-- A table a later migration has removed is skipped.
DO $$
DECLARE
  g record;
BEGIN
  FOR g IN
    SELECT * FROM (VALUES
      ('alert_events',               'INSERT, UPDATE, DELETE'),
      ('alert_notification_config',  'INSERT, UPDATE, DELETE'),
      ('alert_rule_config',          'INSERT, UPDATE, DELETE'),
      ('alert_state',                'INSERT, UPDATE, DELETE'),
      ('backup_events',              'INSERT, UPDATE, DELETE'),
      ('backup_poll_state',          'INSERT, UPDATE, DELETE'),
      ('clip_folder_junction',       'UPDATE'),
      ('custom_commands',            'INSERT, UPDATE, DELETE'),
      ('default_chat_commands',      'INSERT, UPDATE, DELETE'),
      ('discord_log_event_settings', 'INSERT, UPDATE, DELETE'),
      ('discord_settings_audit',     'INSERT, UPDATE, DELETE'),
      ('discord_ticket_answers',     'INSERT, UPDATE, DELETE'),
      ('discord_ticket_events',      'INSERT, UPDATE, DELETE'),
      ('discord_ticket_members',     'INSERT, UPDATE, DELETE'),
      ('discord_ticket_messages',    'INSERT, UPDATE, DELETE'),
      ('discord_ticket_tags',        'INSERT, UPDATE, DELETE'),
      ('discord_tickets',            'INSERT, UPDATE, DELETE'),
      ('ingest_session_stats',       'INSERT, UPDATE, DELETE'),
      ('ingest_sessions',            'INSERT, UPDATE, DELETE'),
      ('irl_geo_track',              'INSERT, UPDATE, DELETE'),
      ('pending_clips',              'UPDATE, DELETE'),
      ('plans',                      'INSERT, UPDATE, DELETE'),
      ('platform_events',            'INSERT, UPDATE, DELETE'),
      ('products',                   'INSERT, UPDATE, DELETE'),
      ('proxmox_vm_alert_settings',  'INSERT, UPDATE, DELETE'),
      ('stream_labels',              'INSERT, UPDATE, DELETE'),
      ('stream_viewer_counts',       'INSERT, UPDATE, DELETE'),
      ('system_events',              'INSERT, UPDATE, DELETE'),
      ('testimonials',               'INSERT, UPDATE, DELETE'),
      ('user_storage_usage',         'INSERT, UPDATE, DELETE'),
      ('users',                      'INSERT, DELETE'),
      ('vods',                       'INSERT, UPDATE, DELETE')
    ) AS v(tbl, privs)
  LOOP
    IF to_regclass(format('public.%I', g.tbl)) IS NOT NULL THEN
      EXECUTE format('REVOKE %s ON TABLE public.%I FROM authenticated', g.privs, g.tbl);
    END IF;
  END LOOP;
END $$;

-- 3. Policies for actions that are not granted ---------------------------------------

-- These three named only the service role, which row-level security does not
-- apply to. system_events_select is unchanged.
DROP POLICY IF EXISTS system_events_insert ON public.system_events;
DROP POLICY IF EXISTS system_events_update ON public.system_events;
DROP POLICY IF EXISTS system_events_delete ON public.system_events;

-- link_discord_integration (security definer) writes the row; update is not
-- granted.
DROP POLICY IF EXISTS integrations_update ON public.integrations_discord;

-- The key tables: a session reads, the service role writes. The policies were
-- FOR ALL with the same conditions.
DROP POLICY IF EXISTS "Users manage own ingest keys" ON public.ingest_stream_keys;
DROP POLICY IF EXISTS "Users read own ingest keys" ON public.ingest_stream_keys;
CREATE POLICY "Users read own ingest keys" ON public.ingest_stream_keys
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users manage own ingest output keys" ON public.ingest_output_keys;
DROP POLICY IF EXISTS "Users read own ingest output keys" ON public.ingest_output_keys;
CREATE POLICY "Users read own ingest output keys" ON public.ingest_output_keys
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "Admins manage ingest node api keys" ON public.ingest_node_api_keys;
DROP POLICY IF EXISTS "Admins read ingest node api keys" ON public.ingest_node_api_keys;
CREATE POLICY "Admins read ingest node api keys" ON public.ingest_node_api_keys
  FOR SELECT TO authenticated
  USING ((SELECT public.is_strong_admin()));

DROP POLICY IF EXISTS "Admins manage node api keys" ON public.obs_node_api_keys;
DROP POLICY IF EXISTS "Admins read node api keys" ON public.obs_node_api_keys;
CREATE POLICY "Admins read node api keys" ON public.obs_node_api_keys
  FOR SELECT TO authenticated
  USING ((SELECT public.is_strong_admin()));

RESET lock_timeout;
