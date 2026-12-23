-- One permissive policy per role and action on user_roles, user_states and
-- user_state_definitions.
--
-- Postgres ORs every permissive policy that applies to a statement, so two
-- policies for the same action are checked on every read. Each table now has
-- one policy per action with the same combined rule as before.

-- user_roles: a user reads their own rows; an smp_admin with a strong session
-- reads every row. Both rules were separate SELECT policies.
DROP POLICY IF EXISTS "Users read own roles" ON public.user_roles;
DROP POLICY IF EXISTS smp_admin_read_roles ON public.user_roles;
CREATE POLICY "Users read own roles, smp admins read all" ON public.user_roles
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) = user_id
    OR (
      (SELECT public.check_user_role('smp_admin'))
      AND (SELECT COALESCE(auth.jwt() ->> 'aal', '') = 'aal2')
    )
  );

-- user_states: the owner reads every key of theirs, sys.* included, and
-- writes only keys outside sys.*. The write rule was one FOR ALL policy,
-- which also counted as a second SELECT policy; it is now one policy each
-- for INSERT, UPDATE and DELETE with the same expressions.
DROP POLICY IF EXISTS "Users write own non-system state" ON public.user_states;
DROP POLICY IF EXISTS "Users add own non-system state" ON public.user_states;
DROP POLICY IF EXISTS "Users change own non-system state" ON public.user_states;
DROP POLICY IF EXISTS "Users remove own non-system state" ON public.user_states;
CREATE POLICY "Users add own non-system state" ON public.user_states
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT auth.uid()) = user_id AND key !~ '^sys\.');
CREATE POLICY "Users change own non-system state" ON public.user_states
  FOR UPDATE TO authenticated
  USING ((SELECT auth.uid()) = user_id AND key !~ '^sys\.')
  WITH CHECK ((SELECT auth.uid()) = user_id AND key !~ '^sys\.');
CREATE POLICY "Users remove own non-system state" ON public.user_states
  FOR DELETE TO authenticated
  USING ((SELECT auth.uid()) = user_id AND key !~ '^sys\.');

-- user_state_definitions: the FOR ALL policy already lets the owner read
-- their rows with the same rule, so the separate SELECT policy goes and the
-- remaining policy is named for what it covers.
DROP POLICY IF EXISTS "Users read own state definitions" ON public.user_state_definitions;
ALTER POLICY "Users write own state definitions" ON public.user_state_definitions
  RENAME TO "Users manage own state definitions";
