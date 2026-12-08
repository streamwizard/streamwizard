-- StreamWizard Live (SWIRL-418): bind each session to its ingest node.
--
-- With two ingest nodes the phone feed and the OBS plugin could land on
-- different nodes, and the node matches them by output key on itself. Each
-- live_sessions and plugin_sessions row now stores the node rest-api handed
-- out, and a new session of the account follows the node of the other side's
-- open session. The node lookup refuses a session bound to another node.
--
-- node_id null: no node from the database (the LIVE_INGEST_ENDPOINTS /
-- LIVE_PLUGIN_INGEST_ENDPOINTS dev fallback), any node may serve it. A
-- deleted node leaves its sessions unbound (SET NULL).
ALTER TABLE "public"."live_sessions"
    ADD COLUMN IF NOT EXISTS "node_id" uuid
        CONSTRAINT "live_sessions_node_id_fkey" REFERENCES "public"."ingest_nodes"("id") ON DELETE SET NULL;
ALTER TABLE "public"."plugin_sessions"
    ADD COLUMN IF NOT EXISTS "node_id" uuid
        CONSTRAINT "plugin_sessions_node_id_fkey" REFERENCES "public"."ingest_nodes"("id") ON DELETE SET NULL;

-- Back the node foreign keys (node deletes).
CREATE INDEX IF NOT EXISTS "live_sessions_node_id_idx" ON "public"."live_sessions" USING btree ("node_id");
CREATE INDEX IF NOT EXISTS "plugin_sessions_node_id_idx" ON "public"."plugin_sessions" USING btree ("node_id");

-- Where the OBS plugin dials this node (its plugin listener).
ALTER TABLE "public"."ingest_nodes"
    ADD COLUMN IF NOT EXISTS "plugin_host" text,
    ADD COLUMN IF NOT EXISTS "plugin_port" integer
        CONSTRAINT "ingest_nodes_plugin_port_check" CHECK ("plugin_port" BETWEEN 1 AND 65535);

COMMENT ON COLUMN "public"."ingest_nodes"."plugin_host" IS
    'Host the OBS plugin dials for this node. null (or plugin_port null): plugins are not sent here.';
COMMENT ON COLUMN "public"."ingest_nodes"."plugin_port" IS
    'Port of the OBS plugin listener on this node. null (or plugin_host null): plugins are not sent here.';

-- create_live_session gets p_node_id. A new parameter makes a new signature,
-- so the old one is dropped first (as in 20261205120000_live_session_latency).
-- The body is the one from 20261205120000_live_session_latency plus node_id.
-- The default NULL keeps a caller that doesn't pass it working.
DROP FUNCTION IF EXISTS "public"."create_live_session"(uuid, uuid, text, text, text, text, text, smallint, inet, integer, integer);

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
    "p_node_id" uuid DEFAULT NULL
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
        (wire_id, user_id, key_id, secret_ciphertext, secret_iv, secret_tag, protocol_version, created_ip, expires_at, latency_ms, node_id)
    VALUES
        (p_wire_id, p_user_id, p_key_id, p_secret_ciphertext, p_secret_iv, p_secret_tag, p_protocol_version, p_created_ip,
         now() + p_lifetime_s * interval '1 second', p_latency_ms, p_node_id)
    RETURNING s.wire_id, s.expires_at, s.latency_ms;
END;
$$;

REVOKE ALL ON FUNCTION "public"."create_live_session"(uuid, uuid, text, text, text, text, text, smallint, inet, integer, integer, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION "public"."create_live_session"(uuid, uuid, text, text, text, text, text, smallint, inet, integer, integer, uuid)
    TO "service_role";

-- create_plugin_session gets p_node_id the same way. The body is the one
-- from 20261126120000_obs_plugin_sessions plus node_id.
DROP FUNCTION IF EXISTS "public"."create_plugin_session"(uuid, text, text, text, text, text, smallint, inet, integer);

CREATE OR REPLACE FUNCTION "public"."create_plugin_session"(
    "p_instance_id" uuid,
    "p_token_hash" text,
    "p_wire_id" text,
    "p_secret_ciphertext" text,
    "p_secret_iv" text,
    "p_secret_tag" text,
    "p_protocol_version" smallint,
    "p_created_ip" inet DEFAULT NULL,
    "p_lifetime_s" integer DEFAULT 86400,
    "p_node_id" uuid DEFAULT NULL
)
RETURNS TABLE ("wire_id" text, "expires_at" timestamptz)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_user_id uuid;
BEGIN
    IF p_lifetime_s IS NULL OR p_lifetime_s < 60 OR p_lifetime_s > 86400 THEN
        RAISE EXCEPTION 'p_lifetime_s must be 60..86400 seconds' USING ERRCODE = '22023';
    END IF;

    SELECT i.user_id INTO v_user_id
    FROM public.obs_plugin_instances i
    WHERE i.id = p_instance_id
      AND i.token_hash = p_token_hash
      AND i.revoked_at IS NULL
    FOR UPDATE;
    IF NOT FOUND THEN
        RETURN;
    END IF;

    UPDATE public.plugin_sessions s
    SET revoked_at = now()
    WHERE s.instance_id = p_instance_id
      AND s.revoked_at IS NULL
      AND s.ended_at IS NULL;

    UPDATE public.obs_plugin_instances i
    SET last_used_at = now(),
        last_ip = p_created_ip
    WHERE i.id = p_instance_id;

    RETURN QUERY
    INSERT INTO public.plugin_sessions AS s
        (wire_id, instance_id, user_id, secret_ciphertext, secret_iv, secret_tag, protocol_version, created_ip, expires_at, node_id)
    VALUES
        (p_wire_id, p_instance_id, v_user_id, p_secret_ciphertext, p_secret_iv, p_secret_tag, p_protocol_version, p_created_ip,
         now() + p_lifetime_s * interval '1 second', p_node_id)
    RETURNING s.wire_id, s.expires_at;
END;
$$;

REVOKE ALL ON FUNCTION "public"."create_plugin_session"(uuid, text, text, text, text, text, smallint, inet, integer, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION "public"."create_plugin_session"(uuid, text, text, text, text, text, smallint, inet, integer, uuid)
    TO "service_role";
