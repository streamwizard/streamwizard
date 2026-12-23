-- A user holds a role once. 20261230160100_user_roles_user_id_role_key.sql
-- adds the unique index; this removes any second copy of the same
-- (user_id, role) first, keeping the oldest row, so the index can be built.
--
-- The user keeps the role, so nothing is revoked: the role change log is
-- switched off for this statement, the way delete_user_data does it.
DO $$
BEGIN
  PERFORM set_config('streamwizard.suppress_role_event', 'on', true);

  DELETE FROM public.user_roles d
   USING public.user_roles k
   WHERE d.user_id = k.user_id
     AND d.role = k.role
     AND (k.created_at, k.id) < (d.created_at, d.id);
END $$;
