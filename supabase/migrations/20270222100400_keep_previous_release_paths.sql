-- The database paths the previous release of the apps still uses, for one
-- release.
--
-- A release changes the database first and the apps minutes later, each when
-- its new build is live. In those minutes the previous apps run on this
-- schema. Four of the paths they use were taken away by earlier migrations
-- and come back here, each as narrow as the old code allows. The migration
-- that removes them again belongs in the release after this one; the apps in
-- this repository use none of them.
--
-- 1. Saving the Twitch token at sign-in. The callback updates the user's own
--    integrations_twitch row with the user's session: the six token columns
--    and, right after, the two scope columns. The column grant and the policy
--    for the own row come back (20270219120000). The token columns stay
--    unreadable, and twitch_user_id and user_id can't be updated.
-- 2. Unlinking Discord. The dashboard deletes the user's own
--    integrations_discord row with the user's session, after the Auth server
--    has removed the identity; when the delete fails, the row stays behind
--    without one. The delete grant and the policy for the own row come back
--    (20270219120000). Inserts and updates stay with the server.
-- 3. A clip from a VOD. The dashboard makes the clip on Twitch and then adds
--    it to pending_clips with the user's session; when that insert fails the
--    user is told the clip failed. The insert comes back for the own channel
--    (20270219140000), with a row limit: 10,000 per channel. The limit counts
--    the channel's rows as the user, so the two columns it looks at are
--    readable for the own channel.
-- 4. Publishing scheduled posts. rest-api calls cms_claim_due_scheduled with
--    the service role. The function comes back as it was before
--    20270211120000, for the service role only. It passes no
--    version, so planned updates of live posts wait for the new rest-api.
--
-- Two more paths stay as they are: the clips on the home page and on the
-- overlays page, which the old code reads through get_showcase_clips without a
-- session. Clips are readable by their owner only (20261216200000) and that
-- function answers the service role only. The old code catches the refusal and
-- shows the fixed set of example clips instead, which is what a new site
-- without clips shows too.
--
-- No rows are read or written.

SET lock_timeout = '10s';

-- 1. Twitch token -------------------------------------------------------------------

GRANT UPDATE (
  access_token_ciphertext, access_token_iv, access_token_tag,
  refresh_token_ciphertext, refresh_token_iv, refresh_token_tag,
  twitch_scopes, scopes_synced_at
) ON TABLE public.integrations_twitch TO authenticated;

DROP POLICY IF EXISTS "integrations_update" ON public.integrations_twitch;
CREATE POLICY "integrations_update" ON public.integrations_twitch
  FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

-- Every column a user fills has a size check (user_table_limits.test.sql). An
-- encrypted Twitch token is a few hundred characters, all of Twitch's scopes
-- together about 3 KB. Rows that are there already are not checked.
ALTER TABLE public.integrations_twitch
  ADD CONSTRAINT integrations_twitch_size_check CHECK (
    char_length(access_token_ciphertext) <= 4000
    AND char_length(access_token_iv) <= 200
    AND char_length(access_token_tag) <= 200
    AND char_length(refresh_token_ciphertext) <= 4000
    AND char_length(refresh_token_iv) <= 200
    AND char_length(refresh_token_tag) <= 200
    AND octet_length(twitch_scopes::text) <= 20000
  ) NOT VALID;

-- 2. Discord link -------------------------------------------------------------------

GRANT DELETE ON TABLE public.integrations_discord TO authenticated;

DROP POLICY IF EXISTS "integrations_delete" ON public.integrations_discord;
CREATE POLICY "integrations_delete" ON public.integrations_discord
  FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- 3. Clip from a VOD ----------------------------------------------------------------

GRANT INSERT (
  id, clip_id, broadcaster_id, status, retry_count, max_retries,
  created_at, last_checked_at, next_retry_at, error_message
) ON TABLE public.pending_clips TO authenticated;
GRANT SELECT (id, broadcaster_id) ON TABLE public.pending_clips TO authenticated;

DROP POLICY IF EXISTS "user can insert pending_clips" ON public.pending_clips;
CREATE POLICY "user can insert pending_clips" ON public.pending_clips
  FOR INSERT TO authenticated
  WITH CHECK (broadcaster_id = (SELECT public.jwt_broadcaster_id()));

DROP POLICY IF EXISTS "Enable users to view their own data only" ON public.pending_clips;
CREATE POLICY "Enable users to view their own data only" ON public.pending_clips
  FOR SELECT TO authenticated
  USING (broadcaster_id = (SELECT public.jwt_broadcaster_id()));

CREATE OR REPLACE TRIGGER pending_clips_row_cap
  BEFORE INSERT ON public.pending_clips
  FOR EACH ROW EXECUTE FUNCTION public.enforce_owner_row_cap('broadcaster_id', '10000');

-- 4. Scheduled posts ----------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.cms_claim_due_scheduled(p_limit integer DEFAULT 20)
RETURNS TABLE (
  content_id uuid,
  scheduled_by uuid,
  ok boolean,
  result jsonb,
  error text,
  detail text,
  retry_at timestamptz
)
LANGUAGE plpgsql
SET search_path = ''
SET lock_timeout = '2s'
AS $$
DECLARE
  due record;
BEGIN
  FOR due IN SELECT d.content_id AS id, d.lock_version AS version FROM public.cms_due_scheduled(p_limit) d LOOP
    RETURN QUERY SELECT * FROM public.cms_finish_scheduled(due.id, due.version, 'passed');
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.cms_claim_due_scheduled(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_claim_due_scheduled(integer) TO service_role;
