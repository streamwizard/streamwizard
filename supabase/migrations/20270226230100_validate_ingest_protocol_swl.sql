-- Checks the rows of both tables against the protocol checks of the last
-- migration. In its own migration, so the scan runs under a lock that lets
-- the tables be read and written.
SET lock_timeout = '10s';

ALTER TABLE public.ingest_sessions VALIDATE CONSTRAINT ingest_sessions_protocol_check;
ALTER TABLE public.ingest_session_stats VALIDATE CONSTRAINT ingest_session_stats_protocol_check;

RESET lock_timeout;
