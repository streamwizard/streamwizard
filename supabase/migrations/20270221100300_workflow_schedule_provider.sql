-- Workflows: the "On a schedule" trigger. Its events come from StreamWizard
-- itself (the engine's schedule tick), not a platform, so the trigger index
-- accepts provider 'streamwizard' next to 'twitch'.

ALTER TABLE public.workflow_triggers DROP CONSTRAINT IF EXISTS workflow_triggers_provider_check;
ALTER TABLE public.workflow_triggers
  ADD CONSTRAINT workflow_triggers_provider_check CHECK (provider IN ('twitch', 'streamwizard'));

-- The tick reads every switched-on schedule each minute.
CREATE INDEX IF NOT EXISTS workflow_triggers_event_type_idx ON public.workflow_triggers (event_type);
