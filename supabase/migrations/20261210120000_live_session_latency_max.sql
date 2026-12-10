-- StreamWizard Live (SWIRL-393): auto-grow delay. A phone that opts in asks
-- for a ceiling (latency_max_ms) next to its start budget (latency_ms); the
-- ingest may grow the session's delay up to it (§4.5). The session stores
-- what rest-api granted, and the create answer and the ingest node lookup
-- state it.
--
-- null: auto-grow off (not asked, nothing above latency_ms to grant, or a
-- row from before this migration). Otherwise latency_ms <= latency_max_ms
-- <= 10000: the ingest and the app refuse anything else.
ALTER TABLE "public"."live_sessions"
    ADD COLUMN IF NOT EXISTS "latency_max_ms" integer
        CONSTRAINT "live_sessions_latency_max_ms_check" CHECK (
            "latency_max_ms" IS NULL
            OR ("latency_ms" IS NOT NULL AND "latency_ms" <= "latency_max_ms" AND "latency_max_ms" <= 10000)
        );

-- create_live_session gets p_latency_max_ms and returns the stored value.
-- A new parameter and return column make a new signature, so the old one is
-- dropped first (as in 20261208120000_session_ingest_node). The body is the
-- one from 20261208120000_session_ingest_node plus latency_max_ms. The
-- default NULL keeps a caller that doesn't pass it working (auto-grow off).
DROP FUNCTION IF EXISTS "public"."create_live_session"(uuid, uuid, text, text, text, text, text, smallint, inet, integer, integer, uuid);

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
    "p_latency_ms" integer DEFAULT NULL,
    "p_node_id" uuid DEFAULT NULL,
    "p_latency_max_ms" integer DEFAULT NULL
)
RETURNS TABLE ("wire_id" text, "expires_at" timestamptz, "latency_ms" integer, "latency_max_ms" integer)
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
    IF p_latency_max_ms IS NOT NULL
       AND (p_latency_ms IS NULL OR p_latency_max_ms < p_latency_ms OR p_latency_max_ms > 10000) THEN
        RAISE EXCEPTION 'p_latency_max_ms must be p_latency_ms..10000 ms' USING ERRCODE = '22023';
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
        (wire_id, user_id, key_id, secret_ciphertext, secret_iv, secret_tag, protocol_version, created_ip, expires_at, latency_ms, node_id, latency_max_ms)
    VALUES
        (p_wire_id, p_user_id, p_key_id, p_secret_ciphertext, p_secret_iv, p_secret_tag, p_protocol_version, p_created_ip,
         now() + p_lifetime_s * interval '1 second', p_latency_ms, p_node_id, p_latency_max_ms)
    RETURNING s.wire_id, s.expires_at, s.latency_ms, s.latency_max_ms;
END;
$$;

REVOKE ALL ON FUNCTION "public"."create_live_session"(uuid, uuid, text, text, text, text, text, smallint, inet, integer, integer, uuid, integer)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION "public"."create_live_session"(uuid, uuid, text, text, text, text, text, smallint, inet, integer, integer, uuid, integer)
    TO "service_role";
