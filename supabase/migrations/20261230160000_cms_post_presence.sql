-- Who else has a post open: a private Realtime channel per post, for admins only.
--
-- The editor joins "cms-post:<post id>" and says two things there: that it is
-- open, and whether something was typed in the last minute. Nothing is stored:
-- Realtime tries a row in realtime.messages to see what the policies allow,
-- and rolls it back.
--
--   read      broadcast and presence. Realtime lets nobody join a private
--             channel who can't read broadcasts on it, also when it only
--             carries presence.
--   send      presence only. Nobody may broadcast here.
--
-- Another topic, another role and a session without the second step match
-- neither policy, so for them nothing changes.
--
-- realtime.messages belongs to Supabase. It has RLS on already, and postgres
-- may only manage its policies: ALTER TABLE and COMMENT ON POLICY fail there.
-- If Supabase doesn't have it, or doesn't allow this, there are no policies
-- and nobody can join: the editor works without, so the deploy goes on.

DO $$
BEGIN
  IF to_regclass('realtime.messages') IS NULL OR to_regprocedure('realtime.topic()') IS NULL THEN
    RAISE WARNING 'Realtime Authorization is not set up here: admins will not see who else has a post open';
    RETURN;
  END IF;

  DROP POLICY IF EXISTS "Admins see who has a post open" ON realtime.messages;
  CREATE POLICY "Admins see who has a post open" ON realtime.messages
    FOR SELECT TO authenticated
    USING (
      extension IN ('broadcast', 'presence')
      AND topic = (SELECT realtime.topic())
      AND topic ~ '^cms-post:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      AND (SELECT public.is_strong_admin())
    );

  DROP POLICY IF EXISTS "Admins say they have a post open" ON realtime.messages;
  CREATE POLICY "Admins say they have a post open" ON realtime.messages
    FOR INSERT TO authenticated
    WITH CHECK (
      extension = 'presence'
      AND topic = (SELECT realtime.topic())
      AND topic ~ '^cms-post:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      AND (SELECT public.is_strong_admin())
    );
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE WARNING 'Not allowed to add policies to realtime.messages: admins will not see who else has a post open';
END;
$$;
