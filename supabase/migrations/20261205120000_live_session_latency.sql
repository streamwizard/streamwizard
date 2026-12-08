-- StreamWizard Live (SWIRL-374): latency presets. The phone picks a latency
-- budget per stream (800..10000 ms) and the session stores it, so the phone
-- and the ingest node lookup always state the same value.
--
-- Nullable: rows created before this migration have none, and rest-api
-- answers LIVE_LATENCY_MS for them, as it did before.
ALTER TABLE "public"."live_sessions"
    ADD COLUMN IF NOT EXISTS "latency_ms" integer
        CONSTRAINT "live_sessions_latency_ms_check" CHECK ("latency_ms" BETWEEN 800 AND 10000);

-- create_live_session gets p_latency_ms and returns the stored value.
-- A new parameter and return column make a new signature, so the old one is
-- dropped first (as in 20261123120000_live_session_renewal). The body is the
-- one from 20261123120000_live_session_renewal plus latency_ms. The default
-- NULL keeps a caller that doesn't pass it working (the env value applies).
DROP FUNCTION IF EXISTS "public"."create_live_session"(uuid, uuid, text, text, text, text, text, smallint, inet, integer);

CREATE OR REPLACE FUNCTION "public"."create_live_session"(
    "p_user_id" uuid,
    "p_key_id" uuid,
    "p_stream_key" text,
    "p_wire_id" text,
    "p_secret_ciphertext" text,
    "p_secret_iv" text,
    "p_secret_tag" text,
    "p_protocol_version" smallint,
    "p_created_ip" inet DEFAULT NULL,
    "p_lifetime_s" integer DEFAULT 86400,
    "p_latency_ms" integer DEFAULT NULL
)
RETURNS TABLE ("wire_id" text, "expires_at" timestamptz, "latency_ms" integer)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    IF p_lifetime_s IS NULL OR p_lifetime_s < 60 OR p_lifetime_s > 86400 THEN
        RAISE EXCEPTION 'p_lifetime_s must be 60..86400 seconds' USING ERRCODE = '22023';
    END IF;
    IF p_latency_ms IS NOT NULL AND (p_latency_ms < 800 OR p_latency_ms > 10000) THEN
        RAISE EXCEPTION 'p_latency_ms must be 800..10000 ms' USING ERRCODE = '22023';
    END IF;

    PERFORM 1
    FROM public.ingest_stream_keys k
    WHERE k.id = p_key_id
      AND k.user_id = p_user_id
      AND k.stream_key = p_stream_key
      AND k.is_active
    FOR UPDATE;
    IF NOT FOUND THEN
        RETURN;
    END IF;

    UPDATE public.live_sessions s
    SET revoked_at = now()
    WHERE s.key_id = p_key_id
      AND s.revoked_at IS NULL
      AND s.ended_at IS NULL;

    RETURN QUERY
    INSERT INTO public.live_sessions AS s
        (wire_id, user_id, key_id, secret_ciphertext, secret_iv, secret_tag, protocol_version, created_ip, expires_at, latency_ms)
    VALUES
        (p_wire_id, p_user_id, p_key_id, p_secret_ciphertext, p_secret_iv, p_secret_tag, p_protocol_version, p_created_ip,
         now() + p_lifetime_s * interval '1 second', p_latency_ms)
    RETURNING s.wire_id, s.expires_at, s.latency_ms;
END;
$$;

REVOKE ALL ON FUNCTION "public"."create_live_session"(uuid, uuid, text, text, text, text, text, smallint, inet, integer, integer)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION "public"."create_live_session"(uuid, uuid, text, text, text, text, text, smallint, inet, integer, integer)
    TO "service_role";
