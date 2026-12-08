-- SW-542: least-privilege pass over role grants and a few policies.
--
-- 1. Policies written for the implicit role `public` now name `authenticated`
--    (testimonials, read by the public site, names anon too). `anon` keeps
--    grants only on what the signed-out site reads: the cms_* tables (already
--    select-only) and testimonials. clips is left to its own migration.
--    TRUNCATE (not covered by RLS) is revoked from authenticated, and new
--    tables and sequences no longer get anon grants by default.
-- 2. obs_instances rows are removed only by the node that hosts the container.
-- 3. The widget library reviews and installs a snapshot of the widget source
--    taken at submission; a listing must point at the author's own widget;
--    installs are counted once per user.
-- 4. Browser roles no longer read or write encrypted token and password
--    columns. The Twitch OAuth callback writes tokens with the service role.
-- 5. Fixed search_path on the remaining functions without one.
-- 6. user_state_definitions gets the same sys.* guard as user_states.

-- 1. Policies and grants --------------------------------------------------------

DO $$
DECLARE
  p record;
BEGIN
  FOR p IN
    SELECT tablename, policyname FROM pg_policies
    WHERE schemaname = 'public' AND roles = '{public}'
      AND tablename NOT IN ('clips', 'testimonials')
  LOOP
    EXECUTE format('ALTER POLICY %I ON public.%I TO authenticated', p.policyname, p.tablename);
  END LOOP;
END $$;

ALTER POLICY "Enable read access for all users" ON public.testimonials TO anon, authenticated;

DO $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
      AND c.relname <> 'clips' AND c.relname NOT LIKE 'cms\_%'
  LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', t.relname);
    EXECUTE format('REVOKE TRUNCATE ON TABLE public.%I FROM authenticated', t.relname);
  END LOOP;
END $$;

GRANT SELECT ON TABLE public.testimonials TO anon;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE TRUNCATE ON TABLES FROM authenticated;

-- 2. obs_instances --------------------------------------------------------------

-- Deleting the row would not stop the container; the node deletes it
-- (service role) when it removes the container.
DROP POLICY IF EXISTS "Users delete own obs instances" ON public.obs_instances;

-- 3. Widget library -----------------------------------------------------------

ALTER TABLE public.overlay_widget_library_entries ADD COLUMN IF NOT EXISTS source jsonb;

COMMENT ON COLUMN public.overlay_widget_library_entries.source IS
  'Widget source (name, description, html, js, extra_css, fields, tags) copied at submission and on each re-submission; review and install use this, never the live widget.';

CREATE OR REPLACE FUNCTION public.overlay_widget_source_snapshot(p_widget_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'name', w.name, 'description', w.description, 'html', w.html, 'js', w.js,
    'extra_css', w.extra_css, 'fields', w.fields, 'tags', w.tags
  )
  FROM public.overlay_widgets w
  WHERE w.id = p_widget_id;
$$;

-- Security invoker: the submitting author reads their own widget under RLS.
REVOKE ALL ON FUNCTION public.overlay_widget_source_snapshot(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.overlay_widget_source_snapshot(uuid) TO authenticated, service_role;

UPDATE public.overlay_widget_library_entries
SET source = public.overlay_widget_source_snapshot(widget_id)
WHERE source IS NULL;

-- The snapshot is what moderators review and what approval publishes, so it
-- is taken when the author submits, and again when they edit the listing,
-- which sends the entry back to review (overlay_widget_library_entries_reset_approval
-- fires first: triggers run in name order). Approval never re-reads the live
-- widget.
CREATE OR REPLACE FUNCTION public.overlay_widget_library_entries_snapshot_source()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' OR (
    NOT NEW.is_approved
    AND (NEW.title, NEW.description, NEW.tags) IS DISTINCT FROM (OLD.title, OLD.description, OLD.tags)
  ) THEN
    NEW.source := public.overlay_widget_source_snapshot(NEW.widget_id);
    IF NEW.source IS NULL THEN
      RAISE EXCEPTION 'widget % not found', NEW.widget_id USING ERRCODE = 'foreign_key_violation';
    END IF;
  ELSE
    NEW.source := OLD.source;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.overlay_widget_library_entries_snapshot_source() FROM public, anon, authenticated;

CREATE OR REPLACE TRIGGER overlay_widget_library_entries_snapshot_source
  BEFORE INSERT OR UPDATE ON public.overlay_widget_library_entries
  FOR EACH ROW EXECUTE FUNCTION public.overlay_widget_library_entries_snapshot_source();

-- Readable like the rest of the row (approved entries, or your own);
-- only the trigger writes it.
GRANT SELECT (source) ON TABLE public.overlay_widget_library_entries TO authenticated;

DROP POLICY IF EXISTS overlay_widget_library_entries_insert ON public.overlay_widget_library_entries;
CREATE POLICY overlay_widget_library_entries_insert ON public.overlay_widget_library_entries
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT auth.uid()) = user_id
    AND EXISTS (
      SELECT 1 FROM public.overlay_widgets w
      WHERE w.id = overlay_widget_library_entries.widget_id AND w.user_id = (SELECT auth.uid())
    )
  );

-- One row per user per entry, so the install counter counts users.
-- Service-role only: written by increment_widget_installs, no policies.
CREATE TABLE IF NOT EXISTS public.overlay_widget_library_installs (
  entry_id uuid NOT NULL REFERENCES public.overlay_widget_library_entries (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entry_id, user_id)
);
CREATE INDEX IF NOT EXISTS overlay_widget_library_installs_user_id_idx
  ON public.overlay_widget_library_installs (user_id);
ALTER TABLE public.overlay_widget_library_installs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.overlay_widget_library_installs FROM anon, authenticated;

-- From the latest definition; now counts the caller once per entry.
CREATE OR REPLACE FUNCTION public.increment_widget_installs(entry_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH ins AS (
    INSERT INTO public.overlay_widget_library_installs (entry_id, user_id)
    SELECT e.id, auth.uid()
    FROM public.overlay_widget_library_entries e
    WHERE e.id = increment_widget_installs.entry_id AND e.is_approved AND auth.uid() IS NOT NULL
    ON CONFLICT DO NOTHING
    RETURNING overlay_widget_library_installs.entry_id
  )
  UPDATE public.overlay_widget_library_entries e
  SET installs = e.installs + 1
  WHERE e.id IN (SELECT ins.entry_id FROM ins);
$$;

REVOKE ALL ON FUNCTION public.increment_widget_installs(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.increment_widget_installs(uuid) TO authenticated, service_role;

-- 4. Token and password columns -------------------------------------------------

REVOKE UPDATE ON TABLE public.integrations_twitch FROM authenticated;
REVOKE UPDATE (
  access_token_ciphertext, access_token_iv, access_token_tag,
  refresh_token_ciphertext, refresh_token_iv, refresh_token_tag,
  twitch_scopes, scopes_synced_at
) ON TABLE public.integrations_twitch FROM authenticated;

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

-- Users only read their instances; the node and rest-api write them.
REVOKE ALL ON TABLE public.obs_instances FROM anon, authenticated;
GRANT SELECT (
  id, user_id, node_id, container_id, container_name, resolution, status,
  vram_allocated_mb, memory_mb, cpu_quota, shm_size, config_template,
  subscription_id, storage_quota_mb, used_storage_bytes, created_at, updated_at
) ON TABLE public.obs_instances TO authenticated;

-- 5. search_path ---------------------------------------------------------------

ALTER FUNCTION public.next_ticket_number(text) SET search_path = '';
ALTER FUNCTION public.record_guild_member_join(text, text, integer) SET search_path = '';
ALTER FUNCTION public.increment_daily_activity(text, text, date, integer, integer, integer, integer) SET search_path = '';
ALTER FUNCTION public.overlay_scenes_set_updated_at() SET search_path = '';
ALTER FUNCTION public.strip_platform_event_text(jsonb, text[]) SET search_path = '';

-- 6. user_state_definitions ------------------------------------------------------

-- Same rule as user_states: sys.* keys are written by the server only.
ALTER POLICY "Users write own state definitions" ON public.user_state_definitions
  USING ((SELECT auth.uid()) = user_id AND key !~ '^sys\.')
  WITH CHECK ((SELECT auth.uid()) = user_id AND key !~ '^sys\.');
