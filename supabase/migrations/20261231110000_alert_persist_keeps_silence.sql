-- alert_worker_tick_persist no longer writes silenced_until on a row that
-- already exists. Only web-admin sets or clears a silence; the worker sends
-- back the value it read at the start of its pass, which can be older than a
-- change an admin made while that pass was running.
--
-- An event can also carry its own created_at: what the worker found out while
-- the database was unreachable is saved later, with the time it happened.
-- Everything else is unchanged from 20260816100000_alert_worker_tick_rpcs.

CREATE OR REPLACE FUNCTION public.alert_worker_tick_persist(
  p_states     jsonb,
  p_events     jsonb,
  p_lock_name  text,
  p_owner      text
)
RETURNS void
LANGUAGE plpgsql
SET search_path = 'public'
AS $$
BEGIN
  IF p_states IS NOT NULL AND jsonb_array_length(p_states) > 0 THEN
    INSERT INTO public.alert_state
      (rule_id, env, entity_id, status, severity, consecutive_breaches,
       first_fired_at, last_notified_at, silenced_until, notify_failed,
       last_value, message)
    SELECT
      r.rule_id, r.env, COALESCE(r.entity_id, ''), COALESCE(r.status, 'ok'),
      r.severity, COALESCE(r.consecutive_breaches, 0),
      r.first_fired_at, r.last_notified_at, r.silenced_until,
      COALESCE(r.notify_failed, false), r.last_value, r.message
    FROM jsonb_to_recordset(p_states) AS r(
      rule_id text, env text, entity_id text, status text, severity text,
      consecutive_breaches integer, first_fired_at timestamptz,
      last_notified_at timestamptz, silenced_until timestamptz,
      notify_failed boolean, last_value double precision, message text)
    -- silenced_until is left out on purpose: see the note at the top.
    ON CONFLICT (rule_id, env, entity_id) DO UPDATE SET
      status               = EXCLUDED.status,
      severity             = EXCLUDED.severity,
      consecutive_breaches = EXCLUDED.consecutive_breaches,
      first_fired_at       = EXCLUDED.first_fired_at,
      last_notified_at     = EXCLUDED.last_notified_at,
      notify_failed        = EXCLUDED.notify_failed,
      last_value           = EXCLUDED.last_value,
      message              = EXCLUDED.message;
  END IF;

  IF p_events IS NOT NULL AND jsonb_array_length(p_events) > 0 THEN
    INSERT INTO public.alert_events
      (rule_id, env, entity_id, event_type, severity, value, message, created_at)
    SELECT
      e.rule_id, e.env, COALESCE(e.entity_id, ''), e.event_type,
      e.severity, e.value, e.message, COALESCE(e.created_at, now())
    FROM jsonb_to_recordset(p_events) AS e(
      rule_id text, env text, entity_id text, event_type text,
      severity text, value double precision, message text,
      created_at timestamptz);
  END IF;

  IF p_lock_name IS NOT NULL THEN
    DELETE FROM public.alert_locks
    WHERE name = p_lock_name AND locked_by = p_owner;
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.alert_worker_tick_persist(jsonb, jsonb, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.alert_worker_tick_persist(jsonb, jsonb, text, text)
  TO service_role;
