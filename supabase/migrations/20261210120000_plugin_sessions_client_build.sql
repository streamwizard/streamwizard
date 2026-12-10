-- SWIRL-327: the OBS plugin's build ("x.y.z" from its User-Agent), stored at
-- session create and returned in the ingest's session lookup. Null when the
-- plugin sent no readable build. create_plugin_session gets p_client_build.
ALTER TABLE "public"."plugin_sessions" ADD COLUMN IF NOT EXISTS "client_build" text;

DROP FUNCTION IF EXISTS "public"."create_plugin_session"(uuid, text, text, text, text, text, smallint, inet, integer, uuid);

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
    "p_node_id" uuid DEFAULT NULL,
    "p_client_build" text DEFAULT NULL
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
        (wire_id, instance_id, user_id, secret_ciphertext, secret_iv, secret_tag, protocol_version, created_ip, expires_at, node_id, client_build)
    VALUES
        (p_wire_id, p_instance_id, v_user_id, p_secret_ciphertext, p_secret_iv, p_secret_tag, p_protocol_version, p_created_ip,
         now() + p_lifetime_s * interval '1 second', p_node_id, p_client_build)
    RETURNING s.wire_id, s.expires_at;
END;
$$;

REVOKE ALL ON FUNCTION "public"."create_plugin_session"(uuid, text, text, text, text, text, smallint, inet, integer, uuid, text)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION "public"."create_plugin_session"(uuid, text, text, text, text, text, smallint, inet, integer, uuid, text)
    TO "service_role";
