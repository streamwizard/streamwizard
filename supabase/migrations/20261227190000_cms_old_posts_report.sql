-- CMS: once a month, a message in the log channel with the live posts that
-- still get views but weren't updated for a long time. SW-689.
--
-- rest-api finds the posts and writes the message. This keeps it to one a
-- month, whatever restarts or runs twice.
CREATE TABLE public.cms_old_posts_reports (
  -- The first day of the month, in UTC.
  month date NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cms_old_posts_reports_pkey PRIMARY KEY (month)
);

-- Service role only, like the rest of the CMS tables: RLS on, no policies.
ALTER TABLE public.cms_old_posts_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cms_old_posts_reports FROM anon, authenticated;
GRANT ALL ON public.cms_old_posts_reports TO service_role;

-- Queues the message and marks the month in one go. False: this month had one.
CREATE FUNCTION public.cms_report_old_posts(p_payload jsonb)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.cms_old_posts_reports (month)
  VALUES (date_trunc('month', now() AT TIME ZONE 'UTC')::date)
  ON CONFLICT (month) DO NOTHING;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- It returns null when the row didn't land. The error undoes the mark, so
  -- the next run tries again.
  IF public.emit_platform_event('content.outdated', NULL, NULL, p_payload) IS NULL THEN
    RAISE EXCEPTION 'the message about old posts could not be queued';
  END IF;
  RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_report_old_posts(jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_report_old_posts(jsonb) TO service_role;
