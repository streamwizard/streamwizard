-- What rest-api posts in streamers' servers: go-live alerts, clips, the recap
-- after a stream, and the Twitch schedule as Discord events.
--
-- Every post has its row before it is sent, and only the process that holds the
-- row's claim sends it. A new alert or clip row counts as claimed by whoever
-- inserted it. A claim older than a minute can be taken again
-- (claim_discord_alert_posts and the two next to it). attempts counts the tries
-- since we last knew that the message isn't in Discord: after more than one it
-- may be there, and for longer than a few minutes Discord doesn't recognise a
-- second copy of the same message.
--
-- Service role only, all six tables: rest-api and the dashboard's server
-- actions write them, after checking whose server it is.

CREATE TABLE public.discord_alert_targets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  broadcaster_id text NOT NULL CHECK (char_length(broadcaster_id) BETWEEN 1 AND 64),
  broadcaster_login text NOT NULL CHECK (char_length(broadcaster_login) BETWEEN 1 AND 64),
  broadcaster_name text NOT NULL CHECK (char_length(broadcaster_name) BETWEEN 1 AND 100),
  avatar_url text CHECK (char_length(avatar_url) <= 500),
  -- The server owner's own channel. Doesn't count for the limit.
  is_own boolean NOT NULL DEFAULT false,
  enabled boolean NOT NULL DEFAULT true,
  channel_id text NOT NULL CHECK (channel_id ~ '^[0-9]{1,20}$'),
  text text NOT NULL DEFAULT '' CHECK (char_length(text) <= 1500),
  ping text CHECK (ping ~ '^(everyone|here|[0-9]{1,20})$'),
  on_end text NOT NULL DEFAULT 'update' CHECK (on_end IN ('update', 'delete', 'keep')),
  -- A stream that started before this gets no alert.
  post_from timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT discord_alert_targets_guild_id_broadcaster_id_key UNIQUE (guild_id, broadcaster_id)
);

CREATE UNIQUE INDEX discord_alert_targets_own_key ON public.discord_alert_targets (guild_id) WHERE is_own;
CREATE INDEX discord_alert_targets_broadcaster_id_idx ON public.discord_alert_targets (broadcaster_id);

CREATE TABLE public.discord_alert_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- SET NULL: the post of a target that is deleted still has to end.
  target_id uuid REFERENCES public.discord_alert_targets (id) ON DELETE SET NULL,
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  broadcaster_id text NOT NULL CHECK (char_length(broadcaster_id) BETWEEN 1 AND 64),
  stream_id text NOT NULL CHECK (char_length(stream_id) BETWEEN 1 AND 64),
  channel_id text NOT NULL CHECK (channel_id ~ '^[0-9]{1,20}$'),
  message_id text CHECK (message_id ~ '^[0-9]{1,20}$'),
  -- 'live' with ended_at set: the stream is over, the message still has to say so.
  state text NOT NULL DEFAULT 'sending' CHECK (state IN ('sending', 'live', 'ended', 'failed')),
  claimed_at timestamptz DEFAULT now(),
  attempts integer NOT NULL DEFAULT 1,
  first_tried_at timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  -- Copied from the target, which can change or go while the stream runs.
  on_end text NOT NULL CHECK (on_end IN ('update', 'delete', 'keep')),
  -- For the message. Emptied once the end is handled.
  title text CHECK (char_length(title) <= 300),
  category text CHECK (char_length(category) <= 200),
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT discord_alert_posts_target_id_stream_id_key UNIQUE (target_id, stream_id),
  CONSTRAINT discord_alert_posts_live_check CHECK (state <> 'live' OR message_id IS NOT NULL)
);

CREATE INDEX discord_alert_posts_guild_id_idx ON public.discord_alert_posts (guild_id, created_at DESC);
CREATE INDEX discord_alert_posts_open_idx ON public.discord_alert_posts (broadcaster_id)
  WHERE state IN ('sending', 'live');
CREATE INDEX discord_alert_posts_due_idx ON public.discord_alert_posts (next_attempt_at)
  WHERE state = 'sending' OR (state = 'live' AND ended_at IS NOT NULL);
CREATE INDEX discord_alert_posts_created_at_idx ON public.discord_alert_posts (created_at);

CREATE TABLE public.discord_clip_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  channel_id text NOT NULL CHECK (channel_id ~ '^[0-9]{1,20}$'),
  scope text NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'folder')),
  -- Scope 'folder' without a folder (it was deleted) posts nothing.
  folder_id uuid REFERENCES public.clip_folders (id) ON DELETE SET NULL,
  min_views integer NOT NULL DEFAULT 0 CHECK (min_views >= 0),
  text text NOT NULL DEFAULT '' CHECK (char_length(text) <= 1500),
  -- Clips from before this are not posted.
  post_from timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX discord_clip_rules_guild_id_idx ON public.discord_clip_rules (guild_id);
CREATE INDEX discord_clip_rules_folder_id_idx ON public.discord_clip_rules (folder_id) WHERE folder_id IS NOT NULL;

-- Which clips a rule posted. twitch_clip_id has no foreign key: a clip can
-- leave our clips table and must not be posted a second time.
CREATE TABLE public.discord_clip_posts (
  rule_id uuid NOT NULL REFERENCES public.discord_clip_rules (id) ON DELETE CASCADE,
  twitch_clip_id text NOT NULL CHECK (char_length(twitch_clip_id) BETWEEN 1 AND 200),
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  channel_id text NOT NULL CHECK (channel_id ~ '^[0-9]{1,20}$'),
  message_id text CHECK (message_id ~ '^[0-9]{1,20}$'),
  state text NOT NULL DEFAULT 'sending' CHECK (state IN ('sending', 'posted', 'failed')),
  claimed_at timestamptz DEFAULT now(),
  attempts integer NOT NULL DEFAULT 1,
  first_tried_at timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (rule_id, twitch_clip_id)
);

CREATE INDEX discord_clip_posts_guild_id_idx ON public.discord_clip_posts (guild_id);
CREATE INDEX discord_clip_posts_due_idx ON public.discord_clip_posts (next_attempt_at) WHERE state = 'sending';
CREATE INDEX discord_clip_posts_created_at_idx ON public.discord_clip_posts (created_at);

-- One recap per stream. It waits until due_at, so a part that starts right
-- after a dropped connection joins the same recap: stream_id is the part it was
-- made for, stream_ids holds all of them (save_discord_recap_part).
CREATE TABLE public.discord_recap_posts (
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  stream_id text NOT NULL CHECK (char_length(stream_id) BETWEEN 1 AND 64),
  stream_ids text[] NOT NULL CHECK (cardinality(stream_ids) BETWEEN 1 AND 50 AND octet_length(stream_ids::text) <= 4096),
  due_at timestamptz NOT NULL,
  channel_id text CHECK (channel_id ~ '^[0-9]{1,20}$'),
  message_id text CHECK (message_id ~ '^[0-9]{1,20}$'),
  state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'sending', 'posted', 'failed')),
  claimed_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  first_tried_at timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (guild_id, stream_id)
);

CREATE INDEX discord_recap_posts_waiting_idx ON public.discord_recap_posts (due_at) WHERE state = 'waiting';
CREATE INDEX discord_recap_posts_due_idx ON public.discord_recap_posts (next_attempt_at) WHERE state = 'sending';
CREATE INDEX discord_recap_posts_created_at_idx ON public.discord_recap_posts (created_at);

-- Twitch schedule segments as Discord events. 'creating': the row is there, the
-- event may not be. 'gone': a person deleted the event in Discord, so we don't
-- make it again.
CREATE TABLE public.discord_schedule_events (
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  twitch_segment_id text NOT NULL CHECK (char_length(twitch_segment_id) BETWEEN 1 AND 500),
  state text NOT NULL DEFAULT 'creating' CHECK (state IN ('creating', 'ready', 'gone')),
  claimed_at timestamptz DEFAULT now(),
  discord_event_id text CHECK (discord_event_id ~ '^[0-9]{1,20}$'),
  starts_at timestamptz NOT NULL,
  -- A hash of what the event says, to see whether it has to change.
  fingerprint text CHECK (char_length(fingerprint) <= 128),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (guild_id, twitch_segment_id),
  CONSTRAINT discord_schedule_events_ready_check CHECK (state <> 'ready' OR discord_event_id IS NOT NULL)
);

CREATE INDEX discord_schedule_events_starts_at_idx ON public.discord_schedule_events (starts_at);

CREATE OR REPLACE TRIGGER discord_alert_targets_updated_at
  BEFORE UPDATE ON public.discord_alert_targets
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER discord_alert_posts_updated_at
  BEFORE UPDATE ON public.discord_alert_posts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER discord_clip_rules_updated_at
  BEFORE UPDATE ON public.discord_clip_rules
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER discord_clip_posts_updated_at
  BEFORE UPDATE ON public.discord_clip_posts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER discord_recap_posts_updated_at
  BEFORE UPDATE ON public.discord_recap_posts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER discord_schedule_events_updated_at
  BEFORE UPDATE ON public.discord_schedule_events
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.discord_alert_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_alert_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_clip_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_clip_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_recap_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_schedule_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discord_alert_targets, public.discord_alert_posts, public.discord_clip_rules,
  public.discord_clip_posts, public.discord_recap_posts, public.discord_schedule_events
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.discord_alert_targets, public.discord_alert_posts,
  public.discord_clip_rules, public.discord_clip_posts, public.discord_recap_posts,
  public.discord_schedule_events TO service_role;
