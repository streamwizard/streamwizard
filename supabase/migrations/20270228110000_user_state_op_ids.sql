-- Exactly-once state writes for workflow steps.
--
-- The workflow engine runs a step, then saves its result. If the engine dies
-- between the two, BullMQ runs the step again, and an "add 1 to deaths" lands
-- twice. The engine now passes the step's idempotency key as p_op_id: the
-- first call records it in user_state_op_log in the same transaction as the
-- write, and any later call with the same id writes nothing and returns the
-- current value.
--
-- Callers that pass no op id (the bot, rest-api, the widget route) behave
-- exactly as before. The log is service-role only, so a signed-in caller that
-- passes an op id gets a permission error instead of a silent dedupe.

SET lock_timeout = '10s';

CREATE TABLE public.user_state_op_log (
  op_id      text PRIMARY KEY CHECK (char_length(op_id) BETWEEN 1 AND 200),
  user_id    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.user_state_op_log IS
  'Op ids of applied state writes (workflow steps), so a retried step writes once. Purged after 2 days.';

CREATE INDEX user_state_op_log_created_at_idx ON public.user_state_op_log (created_at);
CREATE INDEX user_state_op_log_user_id_idx ON public.user_state_op_log (user_id);

-- Service role only: no policies.
ALTER TABLE public.user_state_op_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.user_state_op_log FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.user_state_op_log TO service_role;

-- A new argument means a new signature: drop the old one so a 4-argument call
-- isn't ambiguous between two overloads.
DROP FUNCTION public.apply_user_state_op(uuid, text, text, jsonb);

-- From the body in 20260813120000_user_state_ops.sql, plus the op id and the
-- 'toggle' op.
CREATE FUNCTION public.apply_user_state_op(
  p_user_id uuid,
  p_key     text,
  p_op      text,
  p_value   jsonb DEFAULT NULL,
  p_op_id   text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = 'public'
AS $$
DECLARE
  v_row public.user_states%ROWTYPE;
  v_def public.user_state_definitions%ROWTYPE;
  v_first boolean;
BEGIN
  -- A retried write: return what is there now and change nothing.
  IF p_op_id IS NOT NULL AND p_op <> 'get' THEN
    INSERT INTO public.user_state_op_log (op_id, user_id)
    VALUES (p_op_id, p_user_id)
    ON CONFLICT (op_id) DO NOTHING
    RETURNING true INTO v_first;
    IF v_first IS NULL THEN
      SELECT * INTO v_row FROM public.user_states
      WHERE user_id = p_user_id AND key = p_key;
      RETURN jsonb_build_object(
        'key', p_key, 'value', v_row.value, 'updated_at', v_row.updated_at);
    END IF;
  END IF;

  SELECT * INTO v_def FROM public.user_state_definitions
  WHERE user_id = p_user_id AND key = p_key;

  IF v_def.reset_policy = 'daily' THEN
    UPDATE public.user_states
    SET value = v_def.reset_value, updated_at = now()
    WHERE user_id = p_user_id AND key = p_key
      AND updated_at::date < current_date;
  END IF;

  IF p_op = 'get' THEN
    SELECT * INTO v_row FROM public.user_states
    WHERE user_id = p_user_id AND key = p_key;
    IF v_row.user_id IS NULL THEN
      RETURN jsonb_build_object('key', p_key, 'value', NULL, 'updated_at', NULL);
    END IF;

  ELSIF p_op = 'set' THEN
    IF p_value IS NULL THEN
      RAISE EXCEPTION 'set requires a value'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    INSERT INTO public.user_states (user_id, key, value)
    VALUES (p_user_id, p_key, p_value)
    ON CONFLICT (user_id, key)
      DO UPDATE SET value = EXCLUDED.value, updated_at = now()
    RETURNING * INTO v_row;

  ELSIF p_op = 'increment' THEN
    IF p_value IS NULL OR jsonb_typeof(p_value) <> 'number' THEN
      RAISE EXCEPTION 'increment requires a numeric operand'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    INSERT INTO public.user_states (user_id, key, value)
    VALUES (p_user_id, p_key,
            CASE WHEN v_def.user_id IS NOT NULL
                      AND jsonb_typeof(v_def.reset_value) = 'number'
                 THEN to_jsonb((v_def.reset_value #>> '{}')::numeric
                               + (p_value #>> '{}')::numeric)
                 ELSE p_value END)
    ON CONFLICT (user_id, key) DO NOTHING
    RETURNING * INTO v_row;
    IF v_row.user_id IS NULL THEN
      SELECT * INTO v_row FROM public.user_states
      WHERE user_id = p_user_id AND key = p_key
      FOR UPDATE;
      IF jsonb_typeof(v_row.value) <> 'number' THEN
        RAISE EXCEPTION 'cannot increment non-numeric value at key %', p_key
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
      UPDATE public.user_states
      SET value = to_jsonb((value #>> '{}')::numeric + (p_value #>> '{}')::numeric),
          updated_at = now()
      WHERE user_id = p_user_id AND key = p_key
      RETURNING * INTO v_row;
    END IF;

  ELSIF p_op = 'toggle' THEN
    -- Yes becomes No and back. A value that isn't there yet starts as No.
    INSERT INTO public.user_states (user_id, key, value)
    VALUES (p_user_id, p_key,
            CASE WHEN v_def.user_id IS NOT NULL
                      AND jsonb_typeof(v_def.reset_value) = 'boolean'
                 THEN to_jsonb(NOT v_def.reset_value::boolean)
                 ELSE 'true'::jsonb END)
    ON CONFLICT (user_id, key) DO NOTHING
    RETURNING * INTO v_row;
    IF v_row.user_id IS NULL THEN
      SELECT * INTO v_row FROM public.user_states
      WHERE user_id = p_user_id AND key = p_key
      FOR UPDATE;
      IF jsonb_typeof(v_row.value) <> 'boolean' THEN
        RAISE EXCEPTION 'value at key % is not a yes or no', p_key
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
      UPDATE public.user_states
      SET value = to_jsonb(NOT value::boolean), updated_at = now()
      WHERE user_id = p_user_id AND key = p_key
      RETURNING * INTO v_row;
    END IF;

  ELSIF p_op = 'delete' THEN
    DELETE FROM public.user_states
    WHERE user_id = p_user_id AND key = p_key;
    RETURN jsonb_build_object('key', p_key, 'value', NULL, 'updated_at', now());

  ELSE
    RAISE EXCEPTION 'unknown op %', p_op
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN jsonb_build_object(
    'key', v_row.key, 'value', v_row.value, 'updated_at', v_row.updated_at);
END;
$$;

REVOKE ALL ON FUNCTION public.apply_user_state_op(uuid, text, text, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_user_state_op(uuid, text, text, jsonb, text)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- "Can go below 0": off means a number stops at 0. Values without a
-- definition, and definitions from before this column, keep going below 0, so
-- nothing a widget counts today changes.
-- ---------------------------------------------------------------------------

ALTER TABLE public.user_state_definitions
  ADD COLUMN allow_negative boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.user_state_definitions.allow_negative IS
  'False: a number below 0 is saved as 0 (user_states_stop_at_zero).';

-- ---------------------------------------------------------------------------
-- A trigger and not a line in apply_user_state_op, so every way to write a
-- value follows the rule.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.stop_user_state_at_zero()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- Nested, so text is never read as a number.
  IF jsonb_typeof(NEW.value) = 'number' THEN
    IF (NEW.value #>> '{}')::numeric < 0 AND EXISTS (
      SELECT 1 FROM public.user_state_definitions d
      WHERE d.user_id = NEW.user_id AND d.key = NEW.key AND NOT d.allow_negative
    ) THEN
      NEW.value := '0';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.stop_user_state_at_zero() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER user_states_stop_at_zero
  BEFORE INSERT OR UPDATE OF value ON public.user_states
  FOR EACH ROW EXECUTE FUNCTION public.stop_user_state_at_zero();

-- Retention: an op id only matters while its step can still be retried (a run
-- lives at most about a day), so the engine's daily maintenance clears old ones.
CREATE FUNCTION public.purge_user_state_op_log(p_older_than interval DEFAULT interval '2 days')
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  DELETE FROM public.user_state_op_log WHERE created_at < now() - p_older_than;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.purge_user_state_op_log(interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_user_state_op_log(interval) TO service_role;

RESET lock_timeout;
