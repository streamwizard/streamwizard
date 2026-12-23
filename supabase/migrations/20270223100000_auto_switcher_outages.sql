-- The outage that is going on for a user of the auto scene switcher: since
-- when their stream is gone. The switcher writes it through rest-api and reads
-- it back when it starts, so auto stop counts from the start of the outage and
-- not from the switcher's restart. No row: no outage. Not a column of
-- obs_auto_switcher_configs: that row is the user's own to write, and its
-- updated_at says when they last changed a setting.
CREATE TABLE IF NOT EXISTS public.obs_auto_switcher_outages (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  since timestamptz NOT NULL,
  -- The stream key's id, or the session's where the key isn't known.
  camera text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT obs_auto_switcher_outages_camera_check CHECK (char_length(camera) BETWEEN 1 AND 200)
);

COMMENT ON TABLE public.obs_auto_switcher_outages IS 'Since when a user''s stream is gone, for the auto switcher. Service role only.';

CREATE OR REPLACE TRIGGER obs_auto_switcher_outages_updated_at
  BEFORE UPDATE ON public.obs_auto_switcher_outages
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Service role only: RLS on, no policies, no grant to anon or authenticated.
ALTER TABLE public.obs_auto_switcher_outages ENABLE ROW LEVEL SECURITY;
