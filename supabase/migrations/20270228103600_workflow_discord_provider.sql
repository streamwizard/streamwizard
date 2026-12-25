-- Workflows: triggers of a streamer's Discord server (a slash command, a
-- button, somebody joining). Their events come from our bot, so the trigger
-- index accepts provider 'discord' next to 'twitch' and 'streamwizard'.

SET lock_timeout = '10s';

ALTER TABLE public.workflow_triggers DROP CONSTRAINT IF EXISTS workflow_triggers_provider_check;
ALTER TABLE public.workflow_triggers
  ADD CONSTRAINT workflow_triggers_provider_check CHECK (provider IN ('twitch', 'streamwizard', 'discord'));

RESET lock_timeout;
