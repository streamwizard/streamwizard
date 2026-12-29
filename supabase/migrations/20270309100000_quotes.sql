-- Quotes: what somebody said on stream, saved from chat or on the dashboard and
-- brought back with !quote. Who said or saved it isn't kept.

SET lock_timeout = '10s';

CREATE TABLE public.quotes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  -- What people type after !quote. The trigger below gives it, and it never changes.
  number     integer NOT NULL DEFAULT 0,
  text       text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 400),
  -- The game that was on. Empty when we don't know.
  game       text NOT NULL DEFAULT '' CHECK (char_length(game) <= 100),
  -- The day by the streamer's own clock.
  quoted_on  date NOT NULL DEFAULT current_date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, number)
);

COMMENT ON TABLE public.quotes IS
  'Quotes of a streamer, by number. At most 1000 per streamer, also when the server adds them.';

-- One new quote at a time per streamer, so two mods at once can't get the same
-- number. The cap is here and not in enforce_owner_row_cap, which leaves out
-- the server: chat adds quotes through the server.
CREATE FUNCTION public.number_quote()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_count bigint;
  v_last integer;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('quotes:' || NEW.user_id::text, 0));
  SELECT count(*), coalesce(max(q.number), 0) INTO v_count, v_last FROM public.quotes q WHERE q.user_id = NEW.user_id;
  IF v_count >= 1000 THEN
    RAISE EXCEPTION 'quotes row limit reached (1000)' USING ERRCODE = 'check_violation';
  END IF;
  NEW.number := v_last + 1;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.number_quote() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER quotes_number
  BEFORE INSERT ON public.quotes
  FOR EACH ROW EXECUTE FUNCTION public.number_quote();

CREATE TRIGGER quotes_updated_at
  BEFORE UPDATE ON public.quotes
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.quotes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.quotes FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON TABLE public.quotes TO authenticated;
GRANT INSERT (user_id, text, game, quoted_on), UPDATE (text, game, quoted_on) ON TABLE public.quotes TO authenticated;
GRANT ALL ON TABLE public.quotes TO service_role;

CREATE POLICY "Users manage own quotes"
  ON public.quotes FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

-- !quote, !addquote and !removequote are ready-made commands that are a
-- workflow (@repo/workflows, templates/ready-made.ts).
ALTER TABLE public.workflows
  DROP CONSTRAINT workflows_ready_made_check,
  ADD CONSTRAINT workflows_ready_made_check
    CHECK (ready_made IN ('settitle', 'setgame', 'cmd', 'uptime', 'title', 'game', 'followage', 'accountage', 'quote', 'addquote', 'removequote'));

RESET lock_timeout;
