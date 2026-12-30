-- What an invite link of a streamer's Discord server does for whoever joins
-- through it: a role, a text for the join message, or both. Most links have
-- nothing, so this isn't in discord_invite_links, which the bot writes all day.
--
-- Service role only: the dashboard writes it after checking whose server it is,
-- and the bot reads it.

SET lock_timeout = '10s';

-- What a plan allows, per server. Like the other limits it has no default: a
-- new plan has to say it.
ALTER TABLE public.discord_plan_limits
  ADD COLUMN IF NOT EXISTS max_invite_extras integer NOT NULL DEFAULT 10 CHECK (max_invite_extras >= 0);
ALTER TABLE public.discord_plan_limits ALTER COLUMN max_invite_extras DROP DEFAULT;

CREATE TABLE public.discord_invite_extras (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id text NOT NULL REFERENCES public.discord_servers (guild_id) ON DELETE CASCADE,
  code text NOT NULL,
  -- Everybody who joins through the link gets it, next to the role for new members.
  role_id text CHECK (role_id ~ '^[0-9]{1,20}$'),
  -- Takes the place of the text in the first text block of the join message.
  welcome_text text CHECK (char_length(welcome_text) BETWEEN 1 AND 4096),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT discord_invite_extras_guild_code_key UNIQUE (guild_id, code),
  CONSTRAINT discord_invite_extras_link_fkey FOREIGN KEY (guild_id, code)
    REFERENCES public.discord_invite_links (guild_id, code) ON DELETE CASCADE,
  CONSTRAINT discord_invite_extras_something_check CHECK (role_id IS NOT NULL OR welcome_text IS NOT NULL)
);

ALTER TABLE public.discord_invite_extras ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discord_invite_extras FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.discord_invite_extras TO service_role;

CREATE OR REPLACE TRIGGER discord_invite_extras_updated_at
  BEFORE UPDATE ON public.discord_invite_extras
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- A link that is gone from Discord does nothing any more, so it doesn't count.
-- One that turns out to be there after all is never refused: its row in
-- discord_invite_links changes then, not this one.
CREATE TRIGGER discord_invite_extras_plan_cap
  BEFORE INSERT OR UPDATE OF guild_id, code ON public.discord_invite_extras
  FOR EACH ROW EXECUTE FUNCTION public.enforce_discord_row_cap('max_invite_extras',
    'EXISTS (SELECT 1 FROM public.discord_invite_links l WHERE l.guild_id = t.guild_id AND l.code = t.code AND l.gone_at IS NULL)');

RESET lock_timeout;
