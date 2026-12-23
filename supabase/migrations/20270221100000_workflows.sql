-- SW-554 Workflows foundation: definitions, revisions, the trigger index the bot
-- reads, run history and step log, waits, templates, resource refs and per-plan
-- limits. The queue itself lives in Redis (BullMQ); these tables hold what
-- people look at and edit, plus a few writes per run.
--
-- Access: streamers read and edit their own workflows; run history is theirs
-- to read and only the engine (service role) writes it. Admins read
-- everything for support. Every user-owned row cascades from auth.users, so
-- deleting the account deletes its workflows and their history.

-- Per-plan limits ------------------------------------------------------------
-- One row per plan, plus the 'free' row (plan_id null) for users without a
-- workflows plan. A limit change is a row update, no deploy.
CREATE TABLE IF NOT EXISTS public.workflow_plan_limits (
  id                     text PRIMARY KEY,
  plan_id                text UNIQUE REFERENCES public.plans (id) ON DELETE CASCADE,
  max_workflows          integer NOT NULL CHECK (max_workflows >= 0),
  max_steps_per_workflow integer NOT NULL CHECK (max_steps_per_workflow BETWEEN 1 AND 100),
  max_runs_per_minute    integer NOT NULL CHECK (max_runs_per_minute >= 0),
  history_retention_days integer NOT NULL CHECK (history_retention_days BETWEEN 1 AND 365),
  -- Null: every step type is allowed.
  allowed_step_types     text[],
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workflow_plan_limits_free_check CHECK ((id = 'free') = (plan_id IS NULL))
);

ALTER TABLE public.workflow_plan_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.workflow_plan_limits FROM anon, authenticated;
-- Everyone signed in reads the limits ("4 of 5 workflows"); writes are for admins (policy below).
GRANT SELECT, INSERT, UPDATE, DELETE ON public.workflow_plan_limits TO authenticated;

CREATE POLICY "workflow plan limits are readable by signed-in users"
  ON public.workflow_plan_limits FOR SELECT TO authenticated
  USING (true);
CREATE POLICY "admins add workflow plan limits"
  ON public.workflow_plan_limits FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_strong_admin()));
CREATE POLICY "admins change workflow plan limits"
  ON public.workflow_plan_limits FOR UPDATE TO authenticated
  USING ((SELECT public.is_strong_admin()))
  WITH CHECK ((SELECT public.is_strong_admin()));
CREATE POLICY "admins remove workflow plan limits"
  ON public.workflow_plan_limits FOR DELETE TO authenticated
  USING ((SELECT public.is_strong_admin()));

CREATE OR REPLACE TRIGGER workflow_plan_limits_updated_at
  BEFORE UPDATE ON public.workflow_plan_limits
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

INSERT INTO public.workflow_plan_limits
  (id, plan_id, max_workflows, max_steps_per_workflow, max_runs_per_minute, history_retention_days)
VALUES ('free', NULL, 5, 20, 30, 7)
ON CONFLICT (id) DO NOTHING;

-- Workflows --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.workflows (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  enabled         boolean NOT NULL DEFAULT false,
  template_id     uuid,
  -- The live revision. Null only between creating the workflow and saving its first revision.
  current_version integer,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workflows_enabled_needs_version_check CHECK (NOT enabled OR current_version IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS workflows_user_id_idx ON public.workflows (user_id);

CREATE OR REPLACE TRIGGER workflows_updated_at
  BEFORE UPDATE ON public.workflows
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Revisions are immutable: a save writes a new version and moves current_version.
-- Runs carry their version, so a run waiting in a delay never changes halfway.
CREATE TABLE IF NOT EXISTS public.workflow_revisions (
  workflow_id    uuid NOT NULL REFERENCES public.workflows (id) ON DELETE CASCADE,
  version        integer NOT NULL CHECK (version >= 1),
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version >= 1),
  definition     jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object' AND pg_column_size(definition) <= 262144),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workflow_id, version)
);

ALTER TABLE public.workflows
  DROP CONSTRAINT IF EXISTS workflows_current_revision_fkey,
  ADD CONSTRAINT workflows_current_revision_fkey
    FOREIGN KEY (id, current_version) REFERENCES public.workflow_revisions (workflow_id, version)
    DEFERRABLE INITIALLY DEFERRED;

CREATE OR REPLACE FUNCTION public.workflow_revisions_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'workflow revisions are immutable; save a new version instead'
    USING ERRCODE = 'check_violation';
END;
$$;
REVOKE ALL ON FUNCTION public.workflow_revisions_immutable() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER workflow_revisions_no_update
  BEFORE UPDATE ON public.workflow_revisions
  FOR EACH ROW EXECUTE FUNCTION public.workflow_revisions_immutable();

-- Trigger index: which workflow listens to which neutral event. Written on
-- save next to the revision; the bot caches (broadcaster, event) pairs from it.
CREATE TABLE IF NOT EXISTS public.workflow_triggers (
  workflow_id uuid PRIMARY KEY REFERENCES public.workflows (id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  provider    text NOT NULL CHECK (provider IN ('twitch')),
  event_type  text NOT NULL CHECK (event_type ~ '^[a-z]+\.[a-z_]+$'),
  trigger_type text NOT NULL CHECK (char_length(trigger_type) <= 80),
  config      jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(config) = 'object'),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS workflow_triggers_user_event_idx ON public.workflow_triggers (user_id, event_type);

CREATE OR REPLACE TRIGGER workflow_triggers_updated_at
  BEFORE UPDATE ON public.workflow_triggers
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- What a workflow points at (an overlay player item, later OBS scenes), so the
-- overlay editor can warn before deleting something a workflow uses.
CREATE TABLE IF NOT EXISTS public.workflow_resource_refs (
  workflow_id uuid NOT NULL REFERENCES public.workflows (id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('overlay_item')),
  ref_id      text NOT NULL CHECK (char_length(ref_id) <= 100),
  PRIMARY KEY (workflow_id, kind, ref_id)
);

CREATE INDEX IF NOT EXISTS workflow_resource_refs_ref_idx ON public.workflow_resource_refs (kind, ref_id);

-- Run history and step log -----------------------------------------------------
-- One summary row per run, written when it starts and ends (not per step, to
-- keep the free tier quiet). Ids are deterministic (uuidv5 of workflow + event)
-- so a redelivered event can't start a second run.
CREATE TABLE IF NOT EXISTS public.workflow_runs (
  id            uuid PRIMARY KEY,
  workflow_id   uuid NOT NULL REFERENCES public.workflows (id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  version       integer NOT NULL CHECK (version >= 1),
  status        text NOT NULL DEFAULT 'running'
                  CHECK (status IN ('running', 'succeeded', 'failed', 'skipped', 'cancelled')),
  -- The neutral event that started it, for the history line and "Replay this event".
  trigger_event jsonb NOT NULL CHECK (jsonb_typeof(trigger_event) = 'object' AND pg_column_size(trigger_event) <= 16384),
  is_test       boolean NOT NULL DEFAULT false,
  chain_depth   smallint NOT NULL DEFAULT 0 CHECK (chain_depth BETWEEN 0 AND 10),
  -- Plain words for the streamer; details go to Sentry.
  error         text CHECK (char_length(error) <= 500),
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  CONSTRAINT workflow_runs_finished_check CHECK ((status = 'running') = (finished_at IS NULL))
);

CREATE INDEX IF NOT EXISTS workflow_runs_workflow_started_idx ON public.workflow_runs (workflow_id, started_at DESC);
CREATE INDEX IF NOT EXISTS workflow_runs_user_started_idx ON public.workflow_runs (user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS workflow_runs_running_idx ON public.workflow_runs (started_at) WHERE status = 'running';

-- One row per step. (run_id, seq) is unique so a retried job rewrites its own
-- line instead of adding a second one.
CREATE TABLE IF NOT EXISTS public.workflow_run_steps (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id    uuid NOT NULL REFERENCES public.workflow_runs (id) ON DELETE CASCADE,
  seq       integer NOT NULL CHECK (seq >= 1),
  node_id   text NOT NULL CHECK (char_length(node_id) <= 40),
  step_type text NOT NULL CHECK (char_length(step_type) <= 80),
  outcome   text NOT NULL CHECK (outcome IN ('ok', 'skipped', 'failed', 'rescheduled')),
  message   text CHECK (char_length(message) <= 500),
  detail    jsonb CHECK (detail IS NULL OR pg_column_size(detail) <= 8192),
  at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workflow_run_steps_run_seq_key UNIQUE (run_id, seq)
);

-- Waits for an event ("wait up to 5 minutes for the raider to follow"). Engine
-- only: whoever sets consumed_at first (the event or the timeout) continues the run.
CREATE TABLE IF NOT EXISTS public.workflow_waits (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id      uuid NOT NULL REFERENCES public.workflow_runs (id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  node_id     text NOT NULL CHECK (char_length(node_id) <= 40),
  topic       text NOT NULL CHECK (char_length(topic) <= 80),
  match       jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(match) = 'object'),
  expires_at  timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS workflow_waits_open_idx ON public.workflow_waits (user_id, topic);
CREATE INDEX IF NOT EXISTS workflow_waits_run_id_idx ON public.workflow_waits (run_id);
CREATE INDEX IF NOT EXISTS workflow_waits_consumed_idx ON public.workflow_waits (consumed_at) WHERE consumed_at IS NOT NULL;

-- Templates ("Thank raiders and show their best clip"), managed by admins.
CREATE TABLE IF NOT EXISTS public.workflow_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]{1,60}$'),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  icon        text NOT NULL DEFAULT 'workflow' CHECK (char_length(icon) <= 60),
  definition  jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object' AND pg_column_size(definition) <= 262144),
  is_public   boolean NOT NULL DEFAULT false,
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE TRIGGER workflow_templates_updated_at
  BEFORE UPDATE ON public.workflow_templates
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.workflows
  DROP CONSTRAINT IF EXISTS workflows_template_id_fkey,
  ADD CONSTRAINT workflows_template_id_fkey
    FOREIGN KEY (template_id) REFERENCES public.workflow_templates (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS workflows_template_id_idx ON public.workflows (template_id);

-- RLS --------------------------------------------------------------------------
ALTER TABLE public.workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_triggers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_resource_refs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_run_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_waits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_templates ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.workflows, public.workflow_revisions, public.workflow_triggers,
  public.workflow_resource_refs, public.workflow_runs, public.workflow_run_steps,
  public.workflow_waits, public.workflow_templates
  FROM anon, authenticated;

-- Streamers edit their own workflows through the dashboard's server actions.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.workflows TO authenticated;
GRANT SELECT, INSERT ON public.workflow_revisions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.workflow_triggers TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.workflow_resource_refs TO authenticated;
-- History is read-only for users; the engine writes it with the service role.
GRANT SELECT ON public.workflow_runs, public.workflow_run_steps TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.workflow_templates TO authenticated;
-- workflow_waits: service role only (engine bookkeeping), no grants, no policies.

CREATE POLICY "owners and admins read workflows"
  ON public.workflows FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR (SELECT public.is_strong_admin()));
CREATE POLICY "owners add workflows"
  ON public.workflows FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));
CREATE POLICY "owners change their workflows"
  ON public.workflows FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));
CREATE POLICY "owners delete their workflows"
  ON public.workflows FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()));

CREATE POLICY "owners read their revisions"
  ON public.workflow_revisions FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.workflows w WHERE w.id = workflow_revisions.workflow_id AND w.user_id = (SELECT auth.uid())));
CREATE POLICY "owners add revisions"
  ON public.workflow_revisions FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.workflows w WHERE w.id = workflow_revisions.workflow_id AND w.user_id = (SELECT auth.uid())));
CREATE POLICY "admins read revisions"
  ON public.workflow_revisions FOR SELECT TO authenticated
  USING ((SELECT public.is_strong_admin()));

-- user_id is denormalised for the bot's lookup; it must match the workflow's owner.
CREATE POLICY "owners manage their triggers"
  ON public.workflow_triggers FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (
    user_id = (SELECT auth.uid())
    AND EXISTS (SELECT 1 FROM public.workflows w WHERE w.id = workflow_triggers.workflow_id AND w.user_id = (SELECT auth.uid()))
  );

CREATE POLICY "owners manage their resource refs"
  ON public.workflow_resource_refs FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.workflows w WHERE w.id = workflow_resource_refs.workflow_id AND w.user_id = (SELECT auth.uid())))
  WITH CHECK (EXISTS (SELECT 1 FROM public.workflows w WHERE w.id = workflow_resource_refs.workflow_id AND w.user_id = (SELECT auth.uid())));

CREATE POLICY "owners and admins read runs"
  ON public.workflow_runs FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR (SELECT public.is_strong_admin()));

CREATE POLICY "owners and admins read run steps"
  ON public.workflow_run_steps FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.workflow_runs r
    WHERE r.id = workflow_run_steps.run_id
      AND (r.user_id = (SELECT auth.uid()) OR (SELECT public.is_strong_admin()))
  ));

CREATE POLICY "public templates are readable"
  ON public.workflow_templates FOR SELECT TO authenticated
  USING (is_public OR (SELECT public.is_strong_admin()));
CREATE POLICY "admins manage templates"
  ON public.workflow_templates FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_strong_admin()));
CREATE POLICY "admins update templates"
  ON public.workflow_templates FOR UPDATE TO authenticated
  USING ((SELECT public.is_strong_admin()))
  WITH CHECK ((SELECT public.is_strong_admin()));
CREATE POLICY "admins delete templates"
  ON public.workflow_templates FOR DELETE TO authenticated
  USING ((SELECT public.is_strong_admin()));

-- Limits and retention ---------------------------------------------------------

-- A user's workflow limits: the most generous row among their active plans,
-- or the free row. Engine only (service role); the dashboard gets its own
-- entry point when it needs one.
CREATE OR REPLACE FUNCTION public.workflow_limits_for_user(p_user_id uuid)
RETURNS public.workflow_plan_limits
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT l.*
  FROM public.workflow_plan_limits l
  WHERE l.id = 'free'
     OR l.plan_id IN (
       SELECT s.plan_id FROM public.user_subscriptions s
       WHERE s.user_id = p_user_id
         AND s.status IN ('active', 'trialing', 'past_due')
         AND (s.current_period_end IS NULL OR s.current_period_end > now())
     )
  ORDER BY (l.id = 'free'), l.max_workflows DESC, l.history_retention_days DESC
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.workflow_limits_for_user(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.workflow_limits_for_user(uuid) TO service_role;

-- Retention (run daily by the engine's maintenance queue): finished runs older
-- than the owner's plan retention, with their step log, and consumed or
-- long-expired waits. Deletes at most p_limit runs per call so one call never
-- holds a long lock; the engine calls again while it returns p_limit.
CREATE OR REPLACE FUNCTION public.purge_expired_workflow_runs(p_limit integer DEFAULT 5000)
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_deleted integer;
BEGIN
  WITH retention AS (
    SELECT u.user_id, (public.workflow_limits_for_user(u.user_id)).history_retention_days AS days
    FROM (SELECT DISTINCT r.user_id FROM public.workflow_runs r WHERE r.status <> 'running') u
  ), doomed AS (
    SELECT r.id
    FROM public.workflow_runs r
    JOIN retention t ON t.user_id = r.user_id
    WHERE r.status <> 'running'
      AND r.finished_at < now() - make_interval(days => t.days)
    LIMIT p_limit
  )
  DELETE FROM public.workflow_runs r USING doomed d WHERE r.id = d.id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  DELETE FROM public.workflow_waits
  WHERE (consumed_at IS NOT NULL AND consumed_at < now() - interval '1 day')
     OR expires_at < now() - interval '1 day';

  RETURN v_deleted;
END;
$$;
REVOKE ALL ON FUNCTION public.purge_expired_workflow_runs(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_expired_workflow_runs(integer) TO service_role;

-- Runs still 'running' long after any step could still be pending (waits are
-- capped at 24 h) lost their Redis job: mark them failed so the history says so.
CREATE OR REPLACE FUNCTION public.fail_orphaned_workflow_runs(p_older_than interval DEFAULT interval '26 hours')
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE public.workflow_runs
  SET status = 'failed', finished_at = now(), error = 'This run stopped unexpectedly.'
  WHERE status = 'running' AND started_at < now() - p_older_than;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.fail_orphaned_workflow_runs(interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_orphaned_workflow_runs(interval) TO service_role;
