-- SWIRL-457: a rotated or deactivated stream key also ends its open ingest
-- sessions. An SRT/SRTLA node re-checks its open session while it relays
-- (GET /api/ingest-nodes/sessions/:id) and drops the stream once the row has
-- ended, so a revoked key no longer keeps an encoder on air. The live_sessions
-- part is unchanged. Same trigger (20261120120000_live_sessions.sql).
CREATE OR REPLACE FUNCTION "public"."revoke_live_sessions_for_key"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    UPDATE public.live_sessions s
    SET revoked_at = now()
    WHERE s.key_id = NEW.id
      AND s.revoked_at IS NULL
      AND s.ended_at IS NULL;

    UPDATE public.ingest_sessions i
    SET ended_at = now()
    WHERE i.key_id = NEW.id
      AND i.ended_at IS NULL;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "public"."revoke_live_sessions_for_key"() FROM PUBLIC, anon, authenticated;
