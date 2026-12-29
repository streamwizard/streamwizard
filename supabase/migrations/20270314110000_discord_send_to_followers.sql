-- "Also send to servers that follow this channel": in an announcement channel
-- the bot publishes what it posts. Off for everything that is there now.
ALTER TABLE public.discord_alert_targets
  ADD COLUMN IF NOT EXISTS send_to_followers boolean NOT NULL DEFAULT false;

ALTER TABLE public.discord_clip_rules
  ADD COLUMN IF NOT EXISTS send_to_followers boolean NOT NULL DEFAULT false;

ALTER TABLE public.discord_built_messages
  ADD COLUMN IF NOT EXISTS send_to_followers boolean NOT NULL DEFAULT false;
