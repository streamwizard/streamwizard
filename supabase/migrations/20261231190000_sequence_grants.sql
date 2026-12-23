-- Sequences in public belong to the server. Every one of them backs an
-- identity column (alert_events, platform_events, cms_revalidate_queue,
-- cms_agent_writes), and an identity column draws its numbers without the
-- inserting role holding anything on the sequence. 20261222161000 took the
-- sequence privileges from anon; this takes them from authenticated too, for
-- today's sequences and for new ones.
--
-- A plain `serial` column on a table the browser role inserts into would need
-- `GRANT USAGE` on its sequence in the migration that adds it; the rulebook
-- asks for identity columns instead.

REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM authenticated;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM authenticated;
