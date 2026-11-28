-- StreamWizard Live (SWIRL-221, part of SWIRL-146): plugin tokens for cloud
-- OBS instances, written by obs-instance-manager through rest-api
-- (POST and DELETE /api/obs-nodes/instances/:id/plugin-token).
--
-- Both functions act only on an OBS instance of the calling node, and lock
-- that obs_instances row first, so two calls for one instance run one after
-- the other. rest-api (service role) is the only caller.

-- Gives the cloud OBS instance a new plugin token (its SHA-256 hex hash):
-- a live plugin instance gets the new token_hash (the trigger revokes its
-- open sessions, so the old token and its sessions die); a revoked one is
-- deleted (its sessions go with it) and a new row inserted; no row, insert.
-- The owner comes from the OBS instance. False when the OBS instance is not
-- on this node (or does not exist).
CREATE OR REPLACE FUNCTION "public"."issue_cloud_plugin_token"(
    "p_obs_instance_id" uuid,
    "p_node_id" uuid,
    "p_token_hash" text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_user_id uuid;
    v_id uuid;
    v_revoked_at timestamptz;
BEGIN
    SELECT o.user_id INTO v_user_id
    FROM public.obs_instances o
    WHERE o.id = p_obs_instance_id
      AND o.node_id = p_node_id
    FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RETURN false;
    END IF;

    SELECT i.id, i.revoked_at INTO v_id, v_revoked_at
    FROM public.obs_plugin_instances i
    WHERE i.obs_instance_id = p_obs_instance_id
    FOR UPDATE;

    IF FOUND AND v_revoked_at IS NULL THEN
        UPDATE public.obs_plugin_instances i
        SET token_hash = p_token_hash
        WHERE i.id = v_id;
        RETURN true;
    END IF;

    IF FOUND THEN
        DELETE FROM public.obs_plugin_instances i WHERE i.id = v_id;
    END IF;

    INSERT INTO public.obs_plugin_instances (user_id, kind, name, obs_instance_id, token_hash)
    VALUES (v_user_id, 'cloud', 'Cloud OBS', p_obs_instance_id, p_token_hash);
    RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION "public"."issue_cloud_plugin_token"(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION "public"."issue_cloud_plugin_token"(uuid, uuid, text) TO "service_role";

-- Revokes the cloud OBS instance's plugin token (revoke_obs_plugin_instance:
-- the token and its open sessions die). True when the OBS instance is on
-- this node, also when it has no token or it was revoked before; false
-- otherwise.
CREATE OR REPLACE FUNCTION "public"."revoke_cloud_plugin_token"(
    "p_obs_instance_id" uuid,
    "p_node_id" uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_id uuid;
BEGIN
    PERFORM 1
    FROM public.obs_instances o
    WHERE o.id = p_obs_instance_id
      AND o.node_id = p_node_id
    FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RETURN false;
    END IF;

    SELECT i.id INTO v_id
    FROM public.obs_plugin_instances i
    WHERE i.obs_instance_id = p_obs_instance_id;
    IF FOUND THEN
        PERFORM public.revoke_obs_plugin_instance(v_id);
    END IF;
    RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION "public"."revoke_cloud_plugin_token"(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION "public"."revoke_cloud_plugin_token"(uuid, uuid) TO "service_role";
