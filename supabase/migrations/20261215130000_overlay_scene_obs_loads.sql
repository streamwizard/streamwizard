-- When an overlay last loaded in OBS, so the web app can tell a new streamer
-- "it works" during onboarding and tick "Add it to OBS" on the dashboard.
--
-- The overlay page already reports its loads to web-overlay's telemetry
-- route, which only sent them to PostHog. That route now also records OBS
-- loads here, with the service role. A table of its own rather than a column
-- on overlay_scenes: writing to overlay_scenes would bump its updated_at
-- trigger and reorder the overlay list every time OBS reloads a source.
--
-- Owners read their own rows through the parent scene. Nobody but the service
-- role writes.

CREATE TABLE IF NOT EXISTS public.overlay_scene_obs_loads (
  scene_id uuid PRIMARY KEY REFERENCES public.overlay_scenes (id) ON DELETE CASCADE,
  first_loaded_at timestamptz NOT NULL DEFAULT now(),
  last_loaded_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.overlay_scene_obs_loads ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.overlay_scene_obs_loads FROM anon, authenticated;
GRANT SELECT ON TABLE public.overlay_scene_obs_loads TO authenticated;

DROP POLICY IF EXISTS "overlay_scene_obs_loads_select" ON public.overlay_scene_obs_loads;
CREATE POLICY "overlay_scene_obs_loads_select" ON public.overlay_scene_obs_loads
  AS PERMISSIVE FOR SELECT TO authenticated
  USING ((EXISTS (
    SELECT 1 FROM public.overlay_scenes s
    WHERE s.id = overlay_scene_obs_loads.scene_id AND s.user_id = (SELECT auth.uid())
  )));
