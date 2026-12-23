-- CMS: an agent key works only while its owner's account does.
--
-- cms_agent_key_works stays the one rule for whether a key works. Besides the
-- key itself and the owner's admin role, it now asks whether the owner's
-- account can still sign in: a key of an account that is banned or deleted is
-- refused like one that is turned off, for reads and for writes.
--
-- The agent role calls this too and has no access to auth.users, so the
-- function runs with its owner's rights. It answers yes or no for the row it
-- is given, and only the service role and the agent role may call it.
CREATE OR REPLACE FUNCTION public.cms_agent_key_works(k public.cms_agent_keys)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT k.revoked_at IS NULL AND k.expires_at > now() AND public.check_user_role(k.user_id, 'admin')
    AND EXISTS (
      SELECT 1 FROM auth.users u
      WHERE u.id = k.user_id AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= now())
    );
$$;

REVOKE EXECUTE ON FUNCTION public.cms_agent_key_works(public.cms_agent_keys) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_agent_key_works(public.cms_agent_keys) TO service_role, cms_agent;
