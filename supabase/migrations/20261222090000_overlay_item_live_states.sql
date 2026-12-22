-- What a workflow changed about an overlay element while it is on stream:
-- shown or hidden, another text, a running timer. It sits next to the design
-- in overlay_items instead of in it, so the editor always shows (and saves)
-- what the streamer made, and an overlay that reloads still shows the change.
CREATE TABLE IF NOT EXISTS public.overlay_item_live_states (
  item_id    uuid PRIMARY KEY REFERENCES public.overlay_items (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  -- Null in each of these: as designed.
  visible    boolean,
  text       text CHECK (char_length(text) <= 500),
  -- What the timer showed when it was last started, paused or changed: the
  -- time left for a countdown, the time passed for a stopwatch. At most 30 days.
  timer_ms            bigint CHECK (timer_ms BETWEEN 0 AND 2592000000),
  -- Null while it stands still.
  timer_running_since timestamptz,
  -- Goes up with every change, so an overlay can drop a message that arrives late.
  revision   bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT overlay_item_live_states_timer_check CHECK (timer_running_since IS NULL OR timer_ms IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS overlay_item_live_states_user_id_idx ON public.overlay_item_live_states (user_id);

CREATE OR REPLACE TRIGGER overlay_item_live_states_updated_at
  BEFORE UPDATE ON public.overlay_item_live_states
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.overlay_item_live_states ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.overlay_item_live_states FROM anon, authenticated;
-- Owners read theirs (the editor's note, the data export). Only the service
-- role writes, through apply_overlay_item_live_op.
GRANT SELECT ON public.overlay_item_live_states TO authenticated;
CREATE POLICY "owners read their overlay live states"
  ON public.overlay_item_live_states FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- One live state as the overlay reads it (OverlayItemLiveState in @repo/schemas/overlay-live).
-- A running timer says how long it has been running, not since when: the
-- streamer's PC may have its clock wrong.
CREATE OR REPLACE FUNCTION public.overlay_item_live_state_json(p_state public.overlay_item_live_states, p_scene_id uuid)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'itemId', (p_state).item_id,
    'sceneId', p_scene_id,
    'revision', (p_state).revision,
    'visible', (p_state).visible,
    'text', (p_state).text,
    'timer', CASE WHEN (p_state).timer_ms IS NULL THEN NULL ELSE jsonb_build_object(
      'ms', (p_state).timer_ms,
      'runningForMs', CASE WHEN (p_state).timer_running_since IS NULL THEN NULL
        ELSE GREATEST(0, floor(extract(epoch FROM clock_timestamp() - (p_state).timer_running_since) * 1000)) END
    ) END
  );
$$;
REVOKE ALL ON FUNCTION public.overlay_item_live_state_json(public.overlay_item_live_states, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.overlay_item_live_state_json(public.overlay_item_live_states, uuid) TO service_role;

-- Every live state in one overlay, for the page that draws it.
CREATE OR REPLACE FUNCTION public.list_overlay_live_states(p_scene_id uuid)
RETURNS SETOF jsonb
LANGUAGE sql
VOLATILE
SET search_path = ''
AS $$
  SELECT public.overlay_item_live_state_json(s, p_scene_id)
  FROM public.overlay_item_live_states s
  JOIN public.overlay_items i ON i.id = s.item_id
  WHERE i.scene_id = p_scene_id;
$$;
REVOKE ALL ON FUNCTION public.list_overlay_live_states(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_overlay_live_states(uuid) TO service_role;

-- The one way to change a live state. In the database because "add 30 seconds"
-- from two gift subs at once has to count twice: the row is locked while the
-- new value is worked out from the old one.
--
-- Returns {"outcome": "ok", "state": {...}}, or why it couldn't:
--   gone        no such element in this user's overlays
--   wrong_type  a text or timer change on another kind of element
--   not_started_by_workflow  the timer counts by itself (from the moment the
--               overlay opens, or to a date), so there is nothing to control
CREATE OR REPLACE FUNCTION public.apply_overlay_item_live_op(
  p_user_id uuid,
  p_item_id uuid,
  p_op      text,
  p_text    text DEFAULT NULL,
  p_ms      bigint DEFAULT NULL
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
      revision = revision + 1
  WHERE item_id = p_item_id
  RETURNING * INTO v_state;

  RETURN jsonb_build_object('outcome', 'ok', 'state', public.overlay_item_live_state_json(v_state, v_item.scene_id));
END;
$$;
REVOKE ALL ON FUNCTION public.apply_overlay_item_live_op(uuid, uuid, text, text, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_overlay_item_live_op(uuid, uuid, text, text, bigint) TO service_role;

-- The streamer's own edit wins: changing the text, the visibility or the
-- timer's settings in the editor drops what a workflow made of that same
-- thing. Security definer because owners can't write live states themselves.
CREATE OR REPLACE FUNCTION public.overlay_item_edit_drops_live_state()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_visible boolean := NEW.is_visible IS DISTINCT FROM OLD.is_visible;
  v_text    boolean := NEW.config ->> 'text' IS DISTINCT FROM OLD.config ->> 'text';
  v_timer   boolean := NEW.config ->> 'countdownMode' IS DISTINCT FROM OLD.config ->> 'countdownMode'
                    OR NEW.config ->> 'durationSeconds' IS DISTINCT FROM OLD.config ->> 'durationSeconds'
                    OR NEW.config ->> 'startedBy' IS DISTINCT FROM OLD.config ->> 'startedBy';
BEGIN
  IF v_visible OR v_text OR v_timer THEN
    UPDATE public.overlay_item_live_states
    SET visible = CASE WHEN v_visible THEN NULL ELSE visible END,
        text = CASE WHEN v_text THEN NULL ELSE text END,
        timer_ms = CASE WHEN v_timer THEN NULL ELSE timer_ms END,
        timer_running_since = CASE WHEN v_timer THEN NULL ELSE timer_running_since END,
        revision = revision + 1
    WHERE item_id = NEW.id;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.overlay_item_edit_drops_live_state() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER overlay_items_drop_live_state
  AFTER UPDATE OF is_visible, config ON public.overlay_items
  FOR EACH ROW EXECUTE FUNCTION public.overlay_item_edit_drops_live_state();
