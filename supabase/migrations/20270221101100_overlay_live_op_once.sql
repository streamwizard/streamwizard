-- A workflow step whose answer got lost runs again, and "toggle" or "add 30
-- seconds" must not count twice. Each change can carry an id; the last 20 are
-- kept with the element, and one that is in there changes nothing.
ALTER TABLE public.overlay_item_live_states
  ADD COLUMN IF NOT EXISTS recent_change_ids text[] NOT NULL DEFAULT '{}';

-- Another parameter is another function, so the old one goes. Callers name
-- their arguments, so one that doesn't send an id yet keeps working.
DROP FUNCTION IF EXISTS public.apply_overlay_item_live_op(uuid, uuid, text, text, bigint);

CREATE OR REPLACE FUNCTION public.apply_overlay_item_live_op(
  p_user_id uuid,
  p_item_id uuid,
  p_op      text,
  p_text    text DEFAULT NULL,
  p_ms      bigint DEFAULT NULL,
  p_change_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_item      public.overlay_items%ROWTYPE;
  v_state     public.overlay_item_live_states%ROWTYPE;
  v_stopwatch boolean;
  v_full      bigint;
  v_now       timestamptz;
  v_ms        bigint;
  v_max       CONSTANT bigint := 2592000000;
BEGIN
  IF p_op NOT IN ('show', 'hide', 'toggle', 'set_text', 'timer_start', 'timer_pause', 'timer_restart', 'timer_add', 'reset') THEN
    RAISE EXCEPTION 'unknown overlay operation %', p_op USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT i.* INTO v_item
  FROM public.overlay_items i
  JOIN public.overlay_scenes s ON s.id = i.scene_id
  WHERE i.id = p_item_id AND s.user_id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'gone');
  END IF;

  IF p_op = 'set_text' AND v_item.type <> 'text_widget' THEN
    RETURN jsonb_build_object('outcome', 'wrong_type');
  END IF;
  IF p_op LIKE 'timer\_%' THEN
    IF v_item.type <> 'timer_widget' THEN
      RETURN jsonb_build_object('outcome', 'wrong_type');
    END IF;
    IF v_item.config ->> 'startedBy' IS DISTINCT FROM 'workflow'
       OR v_item.config ->> 'countdownMode' NOT IN ('duration', 'stopwatch') THEN
      RETURN jsonb_build_object('outcome', 'not_started_by_workflow');
    END IF;
    v_stopwatch := v_item.config ->> 'countdownMode' = 'stopwatch';
    v_full := CASE WHEN v_stopwatch THEN 0 ELSE (v_item.config ->> 'durationSeconds')::numeric * 1000 END;
  END IF;

  INSERT INTO public.overlay_item_live_states (item_id, user_id)
  VALUES (p_item_id, p_user_id)
  ON CONFLICT (item_id) DO NOTHING;
  SELECT * INTO v_state FROM public.overlay_item_live_states WHERE item_id = p_item_id FOR UPDATE;

  IF p_change_id = ANY (v_state.recent_change_ids) THEN
    RETURN jsonb_build_object('outcome', 'ok', 'state', public.overlay_item_live_state_json(v_state, v_item.scene_id));
  END IF;

  IF p_op = 'show' THEN
    v_state.visible := true;
  ELSIF p_op = 'hide' THEN
    v_state.visible := false;
  ELSIF p_op = 'toggle' THEN
    v_state.visible := NOT COALESCE(v_state.visible, v_item.is_visible);
  ELSIF p_op = 'set_text' THEN
    -- Null puts the designed text back.
    v_state.text := p_text;
  ELSIF p_op = 'reset' THEN
    v_state.visible := NULL;
    v_state.text := NULL;
    v_state.timer_ms := NULL;
    v_state.timer_running_since := NULL;
  ELSE
    -- Read after the lock: the change this one waited for may have set the
    -- timer going later than this transaction began.
    v_now := clock_timestamp();
    v_ms := COALESCE(v_state.timer_ms, v_full);
    IF v_state.timer_running_since IS NOT NULL THEN
      v_ms := v_ms + CASE WHEN v_stopwatch THEN 1 ELSE -1 END
        * floor(extract(epoch FROM v_now - v_state.timer_running_since) * 1000)::bigint;
    END IF;
    v_ms := LEAST(v_max, GREATEST(0, v_ms));

    IF p_op = 'timer_restart' THEN
      v_ms := v_full;
      v_state.timer_running_since := v_now;
    ELSIF p_op = 'timer_start' THEN
      -- A countdown that ran out starts again from the top.
      IF NOT v_stopwatch AND v_ms = 0 THEN
        v_ms := v_full;
      END IF;
      v_state.timer_running_since := v_now;
    ELSIF p_op = 'timer_pause' THEN
      v_state.timer_running_since := NULL;
    ELSE
      v_ms := LEAST(v_max, GREATEST(0, v_ms + COALESCE(p_ms, 0)));
      v_state.timer_running_since := CASE WHEN v_state.timer_running_since IS NULL THEN NULL ELSE v_now END;
    END IF;
    v_state.timer_ms := v_ms;
  END IF;

  UPDATE public.overlay_item_live_states
  SET visible = v_state.visible,
      text = v_state.text,
      timer_ms = v_state.timer_ms,
      timer_running_since = v_state.timer_running_since,
      recent_change_ids = CASE WHEN p_change_id IS NULL THEN recent_change_ids
        ELSE (p_change_id || recent_change_ids)[1:20] END,
      revision = revision + 1
  WHERE item_id = p_item_id
  RETURNING * INTO v_state;

  RETURN jsonb_build_object('outcome', 'ok', 'state', public.overlay_item_live_state_json(v_state, v_item.scene_id));
END;
$$;
REVOKE ALL ON FUNCTION public.apply_overlay_item_live_op(uuid, uuid, text, text, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_overlay_item_live_op(uuid, uuid, text, text, bigint, text) TO service_role;
