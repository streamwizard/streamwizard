-- A new table in public starts with no access for the browser roles. The
-- migration that creates it states what `authenticated` may do, next to the
-- row policies.
--
-- `authenticated` used to get select, insert, update, delete and maintain on
-- every new table. `anon` already got nothing (20261222161000). The service
-- role keeps everything.
--
-- Only tables created from here on are affected. Tables and grants that exist
-- keep what they have.

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM authenticated;
