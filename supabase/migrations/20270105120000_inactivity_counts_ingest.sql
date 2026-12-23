-- Streaming to an ingest key counts as activity for the 24-month inactivity
-- clean-up, and the list of inactive accounts only works out the activity of
-- accounts that can be on it.
--
-- account_last_activity() took the latest of sign-up, last sign-in, the last
-- session refresh and the last Twitch stream start. Sending a stream to
-- StreamWizard with an ingest key needs no sign-in either, so it now also
-- takes:
--   * ingest_stream_keys.last_used_at: set each time a key opens a session.
--     It stays with the key, so it still counts after the session rows are
--     deleted (90 days).
--   * the latest ingest_sessions.started_at: covers a session whose key
--     wasn't stamped.
-- inactive_account_is_due() and clear_stale_inactivity_warnings() call this
-- function, so the check right before a deletion and the clearing of a
-- warning follow.
--
-- list_inactive_accounts() called it for every account with an email address
-- and filtered afterwards. Activity is never earlier than sign-up or the last
-- sign-in, so an account that signed up or signed in after the cutoff can't be
-- on the list: those are skipped before anything is looked up, and the
-- activity of the rest is worked out once. Same rows as before for the same
-- data.
--
-- Bodies start from 20261222142000_inactive_account_deletion.sql, the latest
-- definition of both.

CREATE OR REPLACE FUNCTION public.account_last_activity(p_user_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT GREATEST(
    u.created_at,
    u.last_sign_in_at,
    (SELECT max(s.updated_at) FROM auth.sessions s WHERE s.user_id = u.id),
    (
      SELECT max(bls.stream_started_at)
      FROM public.integrations_twitch it
      JOIN public.broadcaster_live_status bls ON bls.broadcaster_id = it.twitch_user_id
      WHERE it.user_id = u.id
    ),
    (SELECT max(k.last_used_at) FROM public.ingest_stream_keys k WHERE k.user_id = u.id),
    (SELECT max(i.started_at) FROM public.ingest_sessions i WHERE i.user_id = u.id)
  )
  FROM auth.users u
  WHERE u.id = p_user_id;
$$;

ALTER FUNCTION public.account_last_activity(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.account_last_activity(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_last_activity(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.list_inactive_accounts(p_inactive_before timestamptz, p_limit integer)
RETURNS TABLE (
  user_id uuid,
  email text,
  last_active_at timestamptz,
  warned_at timestamptz,
  deletion_due_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  -- Materialized: the activity of each candidate is worked out once, not once
  -- per place it is used below.
  WITH candidates AS MATERIALIZED (
    SELECT u.id, u.email::text AS email, public.account_last_activity(u.id) AS last_active_at
    FROM auth.users u
    WHERE btrim(COALESCE(u.email, '')) <> ''
      AND (u.created_at IS NULL OR u.created_at < p_inactive_before)
      AND (u.last_sign_in_at IS NULL OR u.last_sign_in_at < p_inactive_before)
  )
  SELECT a.id, a.email, a.last_active_at, w.sent_at, w.deletion_due_at
  FROM candidates a
  LEFT JOIN public.account_inactivity_warnings w
    ON w.user_id = a.id AND w.sent_at IS NOT NULL AND w.claimed_at >= a.last_active_at
  WHERE a.last_active_at < p_inactive_before
    AND NOT public.account_has_plan(a.id)
  ORDER BY a.last_active_at
  LIMIT p_limit;
$$;

ALTER FUNCTION public.list_inactive_accounts(timestamptz, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.list_inactive_accounts(timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_inactive_accounts(timestamptz, integer) TO service_role;
