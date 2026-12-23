-- A new function starts with EXECUTE for its owner and, in public, for the
-- service role. The migration that creates it grants EXECUTE to every other
-- role that calls it.
--
-- `anon` and `authenticated` used to get EXECUTE on every new function in
-- public, by name and through PUBLIC.
--
-- PUBLIC's EXECUTE on new functions is a built-in default that can only be
-- changed for all schemas at once, so the second statement has no IN SCHEMA: a
-- function the migration role creates in any schema, a temporary one included,
-- is granted by name.
--
-- Only functions created from here on are affected. Functions and grants that
-- exist keep what they have.

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
