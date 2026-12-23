-- A user holds a role once (duplicates removed in 20261230160000_user_roles_dedupe.sql).
-- getAdminRoleId reads the row with maybeSingle(), which needs at most one.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS user_roles_user_id_role_key
    ON public.user_roles (user_id, role);
