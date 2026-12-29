-- Ready-made commands that do or look up something (!uptime, !settitle) are
-- workflows the streamer can change, made when they switch one on
-- (@repo/workflows, templates/ready-made.ts). An account has each of them
-- once, and they don't count towards the plan's number of workflows.
--
-- A streamer may write public.workflows straight through PostgREST, so
-- "ready_made" can't be a way around the plan: it is one of a fixed list, once
-- per account, and stays what it was when the workflow was made.

SET lock_timeout = '10s';

ALTER TABLE public.workflows
  ADD COLUMN ready_made text
    CONSTRAINT workflows_ready_made_check
    CHECK (ready_made IN ('settitle', 'setgame', 'cmd', 'uptime', 'title', 'game', 'followage', 'accountage')),
  ADD CONSTRAINT workflows_user_id_ready_made_key UNIQUE (user_id, ready_made);

COMMENT ON COLUMN public.workflows.ready_made IS
  'The ready-made command it was made for. Those don''t count towards the plan''s number of workflows.';

CREATE FUNCTION public.keep_workflow_ready_made()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'a workflow keeps the ready-made command it was made for' USING ERRCODE = 'check_violation';
END;
$$;
REVOKE ALL ON FUNCTION public.keep_workflow_ready_made() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER workflows_keep_ready_made
  BEFORE UPDATE OF ready_made ON public.workflows
  FOR EACH ROW WHEN (NEW.ready_made IS DISTINCT FROM OLD.ready_made)
  EXECUTE FUNCTION public.keep_workflow_ready_made();

-- ---------------------------------------------------------------------------
-- The plan's number of workflows, without the ready-made ones: how many there
-- are, how many are on, what goes off after a downgrade, and the numbers for
-- PostHog.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.enforce_workflow_count_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_max integer;
  v_count integer;
BEGIN
  IF NEW.ready_made IS NOT NULL THEN
    RETURN NEW;
  END IF;
  -- One insert at a time per owner, so two parallel inserts can't both pass the count.
  PERFORM pg_advisory_xact_lock(hashtextextended('workflow_count:' || NEW.user_id::text, 0));
  SELECT (public.workflow_limits_for_user(NEW.user_id)).max_workflows INTO v_max;
  SELECT count(*) INTO v_count FROM public.workflows w WHERE w.user_id = NEW.user_id AND w.ready_made IS NULL;
  IF v_count >= coalesce(v_max, 0) THEN
    RAISE EXCEPTION 'workflow limit reached' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_workflow_enabled_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_max integer;
  v_on integer;
BEGIN
  IF NEW.ready_made IS NULL THEN
    -- One at a time per owner, so two switches at once can't both pass the count.
    PERFORM pg_advisory_xact_lock(hashtextextended('workflow_count:' || NEW.user_id::text, 0));
    SELECT (public.workflow_limits_for_user(NEW.user_id)).max_workflows INTO v_max;
    SELECT count(*) INTO v_on FROM public.workflows w
      WHERE w.user_id = NEW.user_id AND w.enabled AND w.ready_made IS NULL AND w.id <> NEW.id;
    IF v_on >= coalesce(v_max, 0) THEN
      RAISE EXCEPTION 'workflow on limit reached' USING ERRCODE = 'WF402';
    END IF;
  END IF;
  NEW.off_reason := NULL;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.switch_off_workflows_over_limit()
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  WITH ranked AS (
    SELECT w.id, w.user_id, row_number() OVER (PARTITION BY w.user_id ORDER BY w.updated_at DESC, w.id) AS place
    FROM public.workflows w
    WHERE w.enabled AND w.ready_made IS NULL
  ), owners AS (
    SELECT r.user_id, (public.workflow_limits_for_user(r.user_id)).max_workflows AS max_on
    FROM ranked r
    GROUP BY r.user_id
    -- Nobody under the smallest plan's limit needs a lookup.
    HAVING count(*) > (SELECT min(l.max_workflows) FROM public.workflow_plan_limits l)
      AND NOT EXISTS (
        SELECT 1 FROM public.user_subscriptions s
        WHERE s.user_id = r.user_id
          AND NOT public.plan_counts(s.status, s.current_period_end)
          AND public.plan_counts(s.status, s.current_period_end + interval '2 days')
      )
  )
  UPDATE public.workflows w
  SET enabled = false, off_reason = 'plan_limit'
  FROM ranked r JOIN owners o ON o.user_id = r.user_id
  WHERE w.id = r.id AND r.place > o.max_on;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

create or replace view analytics.workflows
with (security_invoker = false, security_barrier = true) as
select
  w.id,
  w.user_id,
  w.enabled,
  w.off_reason is not distinct from 'plan_limit' as is_off_by_plan,
  (select s.step_type from analytics.workflow_steps s where s.workflow_id = w.id and s.kind = 'trigger' limit 1) as trigger_type,
  (select count(*) from analytics.workflow_steps s where s.workflow_id = w.id and s.kind <> 'trigger' and s.step_type <> 'flow.end')::integer as step_count,
  w.current_version as version,
  w.created_at,
  w.updated_at,
  w.ready_made is not null as is_ready_made
from public.workflows w
where not exists (select 1 from public.analytics_opt_outs o where o.user_id = w.user_id);

create or replace view analytics.workflow_usage
with (security_invoker = false, security_barrier = true) as
select
  u.user_id,
  u.workflow_count,
  u.enabled_count,
  l.max_workflows,
  u.largest_step_count,
  l.max_steps_per_workflow
from (
  select
    w.user_id,
    (count(*) filter (where not w.is_ready_made))::integer as workflow_count,
    (count(*) filter (where w.enabled and not w.is_ready_made))::integer as enabled_count,
    max(w.step_count) as largest_step_count
  from analytics.workflows w
  group by w.user_id
) u
cross join lateral (
  select p.max_workflows, p.max_steps_per_workflow
  from public.workflow_plan_limits p
  where p.id = 'free'
     or p.plan_id in (
       select s.plan_id
       from public.user_subscriptions s
       where s.user_id = u.user_id
         and public.plan_counts(s.status, s.current_period_end)
     )
  order by (p.id = 'free'), p.max_workflows desc, p.history_retention_days desc
  limit 1
) l;

-- ---------------------------------------------------------------------------
-- save_workflow_version makes them too. Only p_ready_made is new.
-- ---------------------------------------------------------------------------

DROP FUNCTION public.save_workflow_version(uuid, text, boolean, jsonb, integer, text, text, text, jsonb, uuid, text[], text[], integer);

CREATE FUNCTION public.save_workflow_version(
  p_workflow_id uuid,
  p_name text,
  -- Null: leave On/Off as it is (a new workflow starts off).
  p_enabled boolean,
  p_definition jsonb,
  p_schema_version integer,
  p_provider text,
  p_event_type text,
  p_trigger_type text,
  p_trigger_config jsonb,
  p_user_id uuid DEFAULT NULL,
  p_listens_to text[] DEFAULT '{}',
  p_overlay_items text[] DEFAULT '{}',
  -- The version the edits were made on. Null: save whatever is there now.
  p_expected_version integer DEFAULT NULL,
  -- Which ready-made command a new workflow is for. It keeps that for good.
  p_ready_made text DEFAULT NULL
)
RETURNS TABLE (workflow_id uuid, version integer, enabled boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := coalesce(auth.uid(), CASE WHEN auth.role() = 'service_role' THEN p_user_id END);
  v_workflow uuid := p_workflow_id;
  v_current integer;
  v_version integer;
  v_enabled boolean;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501';
  END IF;

  IF v_workflow IS NULL THEN
    INSERT INTO public.workflows (user_id, name, ready_made) VALUES (v_user, p_name, p_ready_made) RETURNING id INTO v_workflow;
  ELSE
    -- Lock the workflow so two saves at once can't both pass the version check.
    SELECT w.current_version INTO v_current FROM public.workflows w WHERE w.id = v_workflow AND w.user_id = v_user FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'workflow not found' USING ERRCODE = 'P0002';
    END IF;
    IF p_expected_version IS NOT NULL AND v_current IS DISTINCT FROM p_expected_version THEN
      RAISE EXCEPTION 'workflow changed since it was loaded' USING ERRCODE = 'WF409';
    END IF;
  END IF;
  SELECT coalesce(max(r.version), 0) + 1 INTO v_version FROM public.workflow_revisions r WHERE r.workflow_id = v_workflow;

  INSERT INTO public.workflow_revisions (workflow_id, version, schema_version, definition)
    VALUES (v_workflow, v_version, p_schema_version, p_definition);

  INSERT INTO public.workflow_triggers (workflow_id, user_id, provider, event_type, trigger_type, config, listens_to)
    VALUES (v_workflow, v_user, p_provider, p_event_type, p_trigger_type, p_trigger_config, coalesce(p_listens_to, '{}'))
    ON CONFLICT ON CONSTRAINT workflow_triggers_pkey DO UPDATE
      SET provider = excluded.provider, event_type = excluded.event_type,
          trigger_type = excluded.trigger_type, config = excluded.config, listens_to = excluded.listens_to;

  DELETE FROM public.workflow_resource_refs f WHERE f.workflow_id = v_workflow AND f.kind = 'overlay_item';
  INSERT INTO public.workflow_resource_refs (workflow_id, kind, ref_id)
    SELECT DISTINCT v_workflow, 'overlay_item', item FROM unnest(p_overlay_items) AS item WHERE item <> '' LIMIT 100;

  UPDATE public.workflows w
    SET name = p_name, enabled = coalesce(p_enabled, w.enabled), current_version = v_version
    WHERE w.id = v_workflow
    RETURNING w.enabled INTO v_enabled;

  PERFORM public.prune_workflow_revisions(v_workflow);

  RETURN QUERY SELECT v_workflow, v_version, v_enabled;
END;
$$;
REVOKE ALL ON FUNCTION public.save_workflow_version(uuid, text, boolean, jsonb, integer, text, text, text, jsonb, uuid, text[], text[], integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_workflow_version(uuid, text, boolean, jsonb, integer, text, text, text, jsonb, uuid, text[], text[], integer, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- What is switched on now keeps working: !uptime and !followage came over from
-- the old bot (20270301100000_chat_commands.sql) and become their workflow. No
-- other one of these was ever live.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  c_definitions CONSTANT jsonb := jsonb_build_object(
    'uptime', '{"schemaVersion":1,"nodes":[{"id":"trigger","type":"command.used","config":{}},{"id":"first","type":"twitch.stream_now","config":{}},{"id":"check","type":"flow.condition","config":{"when":{"all":[{"field":"steps.first.live","op":"eq","value":true}]}}},{"id":"yes","type":"twitch.send_chat","config":{"message":"The stream has been live for {{ steps.first.uptime }}.","sendAs":"bot"}},{"id":"no","type":"twitch.send_chat","config":{"message":"The stream isn''t live right now.","sendAs":"bot"}}],"edges":[{"from":"trigger","to":"first","kind":"next"},{"from":"first","to":"check","kind":"next"},{"from":"check","to":"yes","kind":"yes"},{"from":"check","to":"no","kind":"no"}]}'::jsonb,
    'followage', '{"schemaVersion":1,"nodes":[{"id":"trigger","type":"command.used","config":{}},{"id":"first","type":"twitch.lookup_viewer","config":{"userId":"{{ event.user.id }}"}},{"id":"check","type":"flow.condition","config":{"when":{"all":[{"field":"steps.first.follows","op":"eq","value":true}]}}},{"id":"yes","type":"twitch.send_chat","config":{"message":"{{ event.name }} has been following for {{ steps.first.followTime }}.","sendAs":"bot"}},{"id":"no","type":"twitch.send_chat","config":{"message":"{{ event.name }} doesn''t follow yet.","sendAs":"bot"}}],"edges":[{"from":"trigger","to":"first","kind":"next"},{"from":"first","to":"check","kind":"next"},{"from":"check","to":"yes","kind":"yes"},{"from":"check","to":"no","kind":"no"}]}'::jsonb
  );
  v_command record;
  v_workflow uuid;
BEGIN
  FOR v_command IN
    SELECT id, user_id, builtin, enabled FROM public.chat_commands WHERE builtin IN ('uptime', 'followage')
  LOOP
    INSERT INTO public.workflows (user_id, name, ready_made)
      VALUES (v_command.user_id, CASE v_command.builtin WHEN 'uptime' THEN 'How long you''re live' ELSE 'How long they follow' END, v_command.builtin)
      RETURNING id INTO v_workflow;
    INSERT INTO public.workflow_revisions (workflow_id, version, schema_version, definition)
      VALUES (v_workflow, 1, 1, c_definitions -> v_command.builtin);
    INSERT INTO public.workflow_triggers (workflow_id, user_id, provider, event_type, trigger_type)
      VALUES (v_workflow, v_command.user_id, 'streamwizard', 'command.used', 'command.used');
    UPDATE public.workflows SET current_version = 1, enabled = v_command.enabled WHERE id = v_workflow;
    UPDATE public.chat_commands
      SET builtin = NULL, answer = NULL, starts_workflow = true, workflow_id = v_workflow, enabled = true
      WHERE id = v_command.id;
  END LOOP;
END;
$$;

DELETE FROM public.chat_commands WHERE builtin IN ('settitle', 'setgame', 'cmd', 'title', 'game', 'accountage');

-- Counting is a step of a workflow. This was never live either.
ALTER TABLE public.chat_commands DROP COLUMN counts;

RESET lock_timeout;
