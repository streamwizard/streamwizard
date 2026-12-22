-- SW-542 and the last part of SW-533: browser roles get only what the apps use.
--
-- 1. Policies written for the implicit role `public` now name `authenticated`.
--    Every one of them checks auth.uid() or the caller's channel, so nothing a
--    signed-in user could do changes.
-- 2. `anon` keeps grants only on what the signed-out site reads: the cms_*
--    tables (already select-only, unchanged here). Everything else it reads or
--    writes goes through a server with the service role.
-- 3. `authenticated` loses TRUNCATE, REFERENCES and TRIGGER, which RLS doesn't
--    cover and no app uses.
-- 4. New tables and sequences no longer start with anon grants, and new tables
--    no longer give authenticated TRUNCATE.
-- 5. obs_instances: users read their own rows without the encrypted password
--    columns. The hosting node (through rest-api, service role) creates,
--    updates and removes rows, together with the container.
-- 6. integrations_twitch / integrations_discord: users read their own row
--    without the encrypted token columns. Which columns authenticated may
--    update is left to 20261222163000_twitch_token_writes_server_only.sql.
-- 7. Fixed search_path on the five functions that had none.
--
-- Changes grants and policies only; no rows are read or written.

SET lock_timeout = '10s';

-- 1. Policies -------------------------------------------------------------------

DO $$
DECLARE
  p record;
BEGIN
  FOR p IN
    SELECT tablename, policyname FROM pg_catalog.pg_policies
    WHERE schemaname = 'public' AND roles = '{public}'
    ORDER BY tablename, policyname
  LOOP
    EXECUTE format('ALTER POLICY %I ON public.%I TO authenticated', p.policyname, p.tablename);
  END LOOP;
END $$;

-- 2 and 3. Table and sequence grants -----------------------------------------------

DO $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_catalog.pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
    ORDER BY c.relname
  LOOP
    IF t.relname NOT LIKE 'cms\_%' THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', t.relname);
    END IF;
    EXECUTE format('REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE public.%I FROM authenticated', t.relname);
  END LOOP;
END $$;

REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon;

-- Reads vods, stream_events and clips as the caller; the dashboard calls it
-- with the user's session.
REVOKE ALL ON FUNCTION public.get_stream_data(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_stream_data(text) TO authenticated, service_role;

-- 4. Defaults for new objects ----------------------------------------------------

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLES FROM authenticated;

-- 5. obs_instances ----------------------------------------------------------------

DROP POLICY IF EXISTS "Users delete own obs instances" ON public.obs_instances;

-- The same columns as NODE_INSTANCE_COLUMNS in queries/obs-nodes/instances.ts.
REVOKE ALL ON TABLE public.obs_instances FROM anon, authenticated;
GRANT SELECT (
  id, user_id, node_id, container_id, container_name, resolution, status,
  vram_allocated_mb, memory_mb, cpu_quota, shm_size, config_template,
  subscription_id, storage_quota_mb, used_storage_bytes, created_at, updated_at
) ON TABLE public.obs_instances TO authenticated;

-- 6. Integration token columns ------------------------------------------------------

REVOKE SELECT ON TABLE public.integrations_twitch FROM authenticated;
GRANT SELECT (
  id, user_id, twitch_user_id, twitch_username, broadcaster_type, description,
  profile_image_url, email, twitch_scopes, scopes_synced_at, token_expires_at,
  created_at, updated_at
) ON TABLE public.integrations_twitch TO authenticated;

REVOKE SELECT ON TABLE public.integrations_discord FROM authenticated;
GRANT SELECT (
  id, user_id, discord_user_id, discord_username, avatar, email, roles,
  server_id, token_expires_at, created_at, updated_at
) ON TABLE public.integrations_discord TO authenticated;

-- 7. search_path ------------------------------------------------------------------

ALTER FUNCTION public.next_ticket_number(text) SET search_path = '';
ALTER FUNCTION public.record_guild_member_join(text, text, integer) SET search_path = '';
ALTER FUNCTION public.increment_daily_activity(text, text, date, integer, integer, integer, integer) SET search_path = '';
ALTER FUNCTION public.overlay_scenes_set_updated_at() SET search_path = '';
ALTER FUNCTION public.strip_platform_event_text(jsonb, text[]) SET search_path = '';

RESET lock_timeout;
