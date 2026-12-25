-- Timed messages, statistics channels, ticket panels and what workflows sent,
-- in streamers' servers.
--
-- Service role only, all four tables: the bot, rest-api, workflow-engine and
-- the dashboard's server actions write them, after checking whose server it is.

-- A message of the message builder that is posted at a set time, once or again
-- and again. The bot claims a run with claim_discord_message_schedules().
CREATE TABLE public.discord_message_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES public.discord_built_messages (id) ON DELETE CASCADE,
  channel_id text NOT NULL CHECK (channel_id ~ '^[0-9]{1,20}$'),
  -- Null: once.
  every_minutes integer CHECK (every_minutes BETWEEN 60 AND 525600),
  -- Whole days keep their local time when the clocks change. An unknown name is refused here.
  timezone text NOT NULL DEFAULT 'UTC' CHECK (char_length(timezone) <= 64 AND (timestamptz '2000-01-01 00:00:00+00' AT TIME ZONE timezone) IS NOT NULL),
  next_run_at timestamptz NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  delete_previous boolean NOT NULL DEFAULT false,
  last_message_ids text[] NOT NULL DEFAULT '{}' CHECK (cardinality(last_message_ids) <= 50 AND octet_length(last_message_ids::text) <= 2048),
  -- About the run at next_run_at. Cleared when next_run_at moves on.
  claimed_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  first_tried_at timestamptz,
  last_run_at timestamptz,
  -- Runs that failed in a row.
  failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  last_error text CHECK (char_length(last_error) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX discord_message_schedules_guild_id_idx ON public.discord_message_schedules (guild_id);
CREATE INDEX discord_message_schedules_message_id_idx ON public.discord_message_schedules (message_id);
CREATE INDEX discord_message_schedules_due_idx ON public.discord_message_schedules (next_run_at) WHERE enabled;

-- Channels whose name shows a number. Discord allows few renames, so the last
-- name is kept to skip the ones that change nothing.
CREATE TABLE public.discord_stat_channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  channel_id text NOT NULL UNIQUE CHECK (channel_id ~ '^[0-9]{1,20}$'),
  kind text NOT NULL CHECK (kind IN ('followers', 'members', 'live')),
  template text NOT NULL CHECK (char_length(template) <= 90 AND strpos(template, '{value}') > 0),
  last_name text CHECK (char_length(last_name) <= 100),
  last_changed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX discord_stat_channels_guild_id_idx ON public.discord_stat_channels (guild_id);

-- Ticket panels of streamers' servers, several per server. Our own server's
-- one panel stays in discord_ticket_settings.
CREATE TABLE public.discord_ticket_panels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  panel jsonb NOT NULL CHECK (octet_length(panel::text) <= 65536),
  -- Which ticket categories the panel offers. Rows of discord_ticket_categories in this server.
  category_ids uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(category_ids) <= 25),
  channel_id text CHECK (channel_id ~ '^[0-9]{1,20}$'),
  message_ids text[] NOT NULL DEFAULT '{}' CHECK (cardinality(message_ids) <= 50 AND octet_length(message_ids::text) <= 2048),
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX discord_ticket_panels_guild_id_idx ON public.discord_ticket_panels (guild_id, position);
-- The name is how the streamer tells them apart. isPanelNameTaken() in packages/supabase goes with this.
CREATE UNIQUE INDEX discord_ticket_panels_name_key ON public.discord_ticket_panels (guild_id, lower(btrim(name)));

-- Which message was sent by which workflow. A workflow may only change or
-- delete the messages it sent itself. Kept for 90 days.
CREATE TABLE public.discord_workflow_messages (
  channel_id text NOT NULL CHECK (channel_id ~ '^[0-9]{1,20}$'),
  message_id text NOT NULL CHECK (message_id ~ '^[0-9]{1,20}$'),
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  workflow_id uuid NOT NULL REFERENCES public.workflows (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel_id, message_id)
);

CREATE INDEX discord_workflow_messages_guild_id_idx ON public.discord_workflow_messages (guild_id);
CREATE INDEX discord_workflow_messages_workflow_id_idx ON public.discord_workflow_messages (workflow_id);
CREATE INDEX discord_workflow_messages_user_id_idx ON public.discord_workflow_messages (user_id);
CREATE INDEX discord_workflow_messages_created_at_idx ON public.discord_workflow_messages (created_at);

CREATE OR REPLACE TRIGGER discord_message_schedules_updated_at
  BEFORE UPDATE ON public.discord_message_schedules
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER discord_stat_channels_updated_at
  BEFORE UPDATE ON public.discord_stat_channels
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER discord_ticket_panels_updated_at
  BEFORE UPDATE ON public.discord_ticket_panels
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.discord_message_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_stat_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_ticket_panels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_workflow_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discord_message_schedules, public.discord_stat_channels, public.discord_ticket_panels,
  public.discord_workflow_messages FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.discord_message_schedules, public.discord_stat_channels,
  public.discord_ticket_panels, public.discord_workflow_messages TO service_role;
