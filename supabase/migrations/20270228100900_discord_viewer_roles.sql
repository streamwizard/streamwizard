-- Viewers who linked their Twitch account to their Discord account, and the
-- roles streamers' servers give for what they are on Twitch.
--
-- A viewer needs no StreamWizard account, so nothing here points at one. The
-- two ids together are personal data: link and unlink only through
-- link_discord_viewer() and unlink_discord_viewer().
--
-- Service role only, all five tables: the bot, rest-api and workflow-engine
-- write them, and a viewer's own link page goes through a server action.

CREATE TABLE public.discord_viewer_links (
  discord_user_id text PRIMARY KEY CHECK (discord_user_id ~ '^[0-9]{1,20}$'),
  twitch_user_id text NOT NULL UNIQUE CHECK (char_length(twitch_user_id) BETWEEN 1 AND 64),
  twitch_login text NOT NULL CHECK (char_length(twitch_login) BETWEEN 1 AND 64),
  twitch_display_name text NOT NULL CHECK (char_length(twitch_display_name) BETWEEN 1 AND 100),
  linked_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Linked viewers who are a member of that server right now, and when to look
-- at their follow, sub, VIP and moderator status again.
CREATE TABLE public.discord_server_viewers (
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  discord_user_id text NOT NULL REFERENCES public.discord_viewer_links (discord_user_id) ON DELETE CASCADE,
  next_check_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (guild_id, discord_user_id)
);

CREATE INDEX discord_server_viewers_discord_user_id_idx ON public.discord_server_viewers (discord_user_id);
CREATE INDEX discord_server_viewers_next_check_at_idx ON public.discord_server_viewers (next_check_at);

CREATE TABLE public.discord_role_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('follower', 'subscriber', 'vip', 'moderator', 'reward')),
  -- Null: any tier.
  sub_tier text CHECK (sub_tier IN ('1000', '2000', '3000')),
  reward_id text CHECK (char_length(reward_id) BETWEEN 1 AND 100),
  reward_title text CHECK (char_length(reward_title) <= 200),
  role_id text NOT NULL CHECK (role_id ~ '^[0-9]{1,20}$'),
  -- Null: the role stays.
  grant_days integer CHECK (grant_days BETWEEN 1 AND 365),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT discord_role_rules_sub_tier_kind_check CHECK (sub_tier IS NULL OR kind = 'subscriber'),
  CONSTRAINT discord_role_rules_reward_kind_check CHECK ((kind = 'reward') = (reward_id IS NOT NULL)),
  CONSTRAINT discord_role_rules_grant_days_kind_check CHECK (grant_days IS NULL OR kind = 'reward')
);

CREATE UNIQUE INDEX discord_role_rules_kind_tier_key ON public.discord_role_rules (guild_id, kind, sub_tier)
  NULLS NOT DISTINCT WHERE kind <> 'reward';
CREATE UNIQUE INDEX discord_role_rules_reward_key ON public.discord_role_rules (guild_id, reward_id)
  WHERE kind = 'reward';
CREATE INDEX discord_role_rules_guild_id_idx ON public.discord_role_rules (guild_id);
CREATE INDEX discord_role_rules_reward_id_idx ON public.discord_role_rules (reward_id) WHERE reward_id IS NOT NULL;

-- One row per role we give one person for one reason, from the request until
-- the role is taken back:
--   waiting  the person isn't linked, or isn't in the server
--   give     the role has to be put on
--   active   the role is on
--   take     the role has to come off
--   done     nothing left to do (the row goes after 7 days)
-- source_key keeps a reason from making a second row:
--   live:<guild>:<stream>, twitch:<rule>:<discord user>:<role>,
--   reward:<redemption>:<rule>, workflow:<run>:<step>
CREATE TABLE public.discord_role_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  -- One of the two is known from the start. Giving a role takes the Discord id.
  discord_user_id text CHECK (discord_user_id ~ '^[0-9]{1,20}$'),
  twitch_user_id text CHECK (char_length(twitch_user_id) BETWEEN 1 AND 64),
  role_id text NOT NULL CHECK (role_id ~ '^[0-9]{1,20}$'),
  source text NOT NULL CHECK (source IN ('live', 'twitch', 'reward', 'workflow')),
  -- SET NULL: the row stays after its rule is deleted, so the role still comes off.
  rule_id uuid REFERENCES public.discord_role_rules (id) ON DELETE SET NULL,
  source_key text NOT NULL UNIQUE CHECK (char_length(source_key) BETWEEN 1 AND 200),
  state text NOT NULL CHECK (state IN ('waiting', 'give', 'active', 'take', 'done')),
  -- True: the member had the role before we came, so it isn't ours to take.
  -- Written before the role is put on. Null: we never touched it.
  already_had boolean,
  -- How long the role stays, counted from when it is given. Null: until something ends it.
  grant_days integer CHECK (grant_days BETWEEN 1 AND 365),
  -- The last moment to give a role that waits for its person.
  give_before timestamptz,
  expires_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  claimed_at timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  -- When state last changed. The trigger below writes it.
  changed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT discord_role_grants_person_check CHECK (discord_user_id IS NOT NULL OR twitch_user_id IS NOT NULL),
  CONSTRAINT discord_role_grants_member_check CHECK (discord_user_id IS NOT NULL OR state IN ('waiting', 'done')),
  -- We don't keep who somebody is for a role they may never come back for.
  CONSTRAINT discord_role_grants_waiting_check CHECK (state <> 'waiting' OR num_nonnulls(give_before, expires_at) > 0),
  CONSTRAINT discord_role_grants_active_check CHECK (state <> 'active' OR already_had IS NOT NULL),
  -- We only take what we gave.
  CONSTRAINT discord_role_grants_take_check CHECK (state <> 'take' OR already_had IS FALSE)
);

-- The queue, the ones whose time runs out, and the ones waiting for their person.
CREATE INDEX discord_role_grants_due_idx ON public.discord_role_grants (next_attempt_at)
  WHERE state IN ('give', 'take');
CREATE INDEX discord_role_grants_expires_at_idx ON public.discord_role_grants (expires_at)
  WHERE expires_at IS NOT NULL AND state IN ('waiting', 'give', 'active');
CREATE INDEX discord_role_grants_waiting_idx ON public.discord_role_grants (give_before) WHERE state = 'waiting';
-- One person's grants, by either id, and every grant of one role in one server.
CREATE INDEX discord_role_grants_guild_person_role_idx
  ON public.discord_role_grants (guild_id, discord_user_id, role_id);
CREATE INDEX discord_role_grants_discord_user_id_idx ON public.discord_role_grants (discord_user_id)
  WHERE discord_user_id IS NOT NULL;
CREATE INDEX discord_role_grants_twitch_user_id_idx ON public.discord_role_grants (twitch_user_id)
  WHERE twitch_user_id IS NOT NULL;
CREATE INDEX discord_role_grants_rule_id_idx ON public.discord_role_grants (rule_id) WHERE rule_id IS NOT NULL;
CREATE INDEX discord_role_grants_done_idx ON public.discord_role_grants (changed_at) WHERE state = 'done';
-- A person has one open grant per reward rule: redeeming again makes it last longer.
CREATE UNIQUE INDEX discord_role_grants_open_reward_key ON public.discord_role_grants (rule_id, twitch_user_id)
  WHERE source = 'reward' AND state IN ('waiting', 'give', 'active');

CREATE FUNCTION public.stamp_discord_role_grant_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.changed_at := now();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.stamp_discord_role_grant_change() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER discord_role_grants_changed_at
  BEFORE UPDATE OF state ON public.discord_role_grants
  FOR EACH ROW WHEN (NEW.state IS DISTINCT FROM OLD.state)
  EXECUTE FUNCTION public.stamp_discord_role_grant_change();

-- Written before each role change we make ourselves, so the bot doesn't take
-- its own change for one a person made. Gone after a day.
CREATE TABLE public.discord_role_marks (
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  discord_user_id text NOT NULL CHECK (discord_user_id ~ '^[0-9]{1,20}$'),
  role_id text NOT NULL CHECK (role_id ~ '^[0-9]{1,20}$'),
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (guild_id, discord_user_id, role_id)
);

CREATE INDEX discord_role_marks_changed_at_idx ON public.discord_role_marks (changed_at);

CREATE OR REPLACE TRIGGER discord_viewer_links_updated_at
  BEFORE UPDATE ON public.discord_viewer_links
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER discord_role_rules_updated_at
  BEFORE UPDATE ON public.discord_role_rules
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER discord_role_grants_updated_at
  BEFORE UPDATE ON public.discord_role_grants
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.discord_viewer_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_server_viewers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_role_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_role_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discord_role_marks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discord_viewer_links, public.discord_server_viewers, public.discord_role_rules,
  public.discord_role_grants, public.discord_role_marks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.discord_viewer_links, public.discord_server_viewers,
  public.discord_role_rules, public.discord_role_grants, public.discord_role_marks TO service_role;
