-- Plans are granted, changed and revoked by the server only: web-admin's
-- subscription actions run with the service role after the admin check, and
-- log every change as a platform event. No app writes user_subscriptions with
-- a user session, so the browser role keeps SELECT (a user's own rows; every
-- row for a strong-session admin) and loses the rest.

DROP POLICY IF EXISTS "admins can manage all subscriptions" ON public.user_subscriptions;
DROP POLICY IF EXISTS "admins can read all subscriptions" ON public.user_subscriptions;
CREATE POLICY "admins can read all subscriptions" ON public.user_subscriptions
  FOR SELECT TO authenticated
  USING ((SELECT public.is_strong_admin()));

REVOKE INSERT, UPDATE, DELETE ON public.user_subscriptions FROM authenticated;
