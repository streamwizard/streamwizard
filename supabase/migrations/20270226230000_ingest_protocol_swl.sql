-- swl is the protocol of the StreamWizard phone apps. A session and its stats
-- rows may carry it, next to RTMP, SRT and SRTLA. Every row that is there
-- passes, so the checks are added NOT VALID and the next migration goes over
-- the rows without holding up the tables.
SET lock_timeout = '10s';

ALTER TABLE public.ingest_sessions
  DROP CONSTRAINT IF EXISTS ingest_sessions_protocol_check,
  ADD CONSTRAINT ingest_sessions_protocol_check
    CHECK (protocol IN ('rtmp', 'srt', 'srtla', 'swl')) NOT VALID;

ALTER TABLE public.ingest_session_stats
  DROP CONSTRAINT IF EXISTS ingest_session_stats_protocol_check,
  ADD CONSTRAINT ingest_session_stats_protocol_check
    CHECK (protocol IN ('rtmp', 'srt', 'srtla', 'swl')) NOT VALID;

RESET lock_timeout;
