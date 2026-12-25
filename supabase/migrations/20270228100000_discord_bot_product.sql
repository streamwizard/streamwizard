-- The Discord bot for streamers' own servers: a product with one plan. The
-- plan has no price: an admin grants it to the people we invite, so it goes
-- through the same access check, grant screen and end date as every plan.

INSERT INTO public.products (id, name, description) VALUES
  ('discord_bot', 'Discord bot', 'The StreamWizard bot in your own Discord server')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.plans (id, product_id, name, limits, sort_order) VALUES
  ('discord_bot_invite', 'discord_bot', 'Invited', '{}', 1)
ON CONFLICT (id) DO NOTHING;

-- What a plan allows. One row per plan that has limits of its own, plus the
-- 'free' row (plan_id null) for every other plan. All of them count per
-- server, except max_servers and max_commands, which count per account.
CREATE TABLE public.discord_plan_limits (
  id text PRIMARY KEY CHECK (char_length(id) BETWEEN 1 AND 60),
  plan_id text UNIQUE REFERENCES public.plans (id) ON DELETE CASCADE,
  max_servers integer NOT NULL CHECK (max_servers >= 0),
  -- Other streamers. The owner's own channel doesn't count.
  max_alert_targets integer NOT NULL CHECK (max_alert_targets >= 0),
  max_clip_rules integer NOT NULL CHECK (max_clip_rules >= 0),
  max_reward_roles integer NOT NULL CHECK (max_reward_roles >= 0),
  max_ticket_panels integer NOT NULL CHECK (max_ticket_panels >= 0),
  max_voice_hubs integer NOT NULL CHECK (max_voice_hubs >= 0),
  max_messages integer NOT NULL CHECK (max_messages >= 0),
  max_message_schedules integer NOT NULL CHECK (max_message_schedules >= 0),
  max_stat_channels integer NOT NULL CHECK (max_stat_channels >= 0),
  -- Workflows that start with a slash command. Checked when a workflow is saved or switched on.
  max_commands integer NOT NULL CHECK (max_commands >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT discord_plan_limits_free_check CHECK ((id = 'free') = (plan_id IS NULL))
);

-- Service role only: our servers read the limits and show them on the page.
ALTER TABLE public.discord_plan_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discord_plan_limits FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.discord_plan_limits TO service_role;

CREATE OR REPLACE TRIGGER discord_plan_limits_updated_at
  BEFORE UPDATE ON public.discord_plan_limits
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

INSERT INTO public.discord_plan_limits
  (id, plan_id, max_servers, max_alert_targets, max_clip_rules, max_reward_roles, max_ticket_panels,
   max_voice_hubs, max_messages, max_message_schedules, max_stat_channels, max_commands)
VALUES ('free', NULL, 3, 5, 1, 2, 3, 2, 10, 5, 3, 10)
ON CONFLICT (id) DO NOTHING;

-- A user's limits: the most generous row among their plans that count, or the
-- free row. The same choice as public.workflow_limits_for_user().
CREATE FUNCTION public.discord_limits_for_user(p_user_id uuid)
RETURNS public.discord_plan_limits
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT l.*
  FROM public.discord_plan_limits l
  WHERE l.id = 'free'
     OR l.plan_id IN (
       SELECT s.plan_id FROM public.user_subscriptions s
       WHERE s.user_id = p_user_id
         AND public.plan_counts(s.status, s.current_period_end)
     )
  ORDER BY (l.id = 'free'), l.max_servers DESC, l.max_alert_targets DESC
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.discord_limits_for_user(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.discord_limits_for_user(uuid) TO service_role;
