-- StreamWizard Live (SWIRL-219, part of SWIRL-146): the OBS plugin's
-- credentials.
--
-- obs_plugin_instances: one row per OBS instance that may run the plugin,
-- the unit of revocation. The plugin holds a long-lived plugin token
-- ("swlp_" + 32 random bytes as base64url); only its SHA-256 is stored.
-- kind 'cloud' is a cloud OBS instance (obs_instances), kind 'home' a
-- streamer's own OBS (device-code login, not built yet).
--
-- plugin_sessions: one row per session the plugin opens with its token
-- (POST /api/obs-plugin/sessions). Shaped like live_sessions: the ingest
-- node looks a session up by wire id
-- (GET /api/ingest-nodes/plugin-sessions/:session_id) and gets the same
-- secret back, so both ends derive the same keys. The secret is stored
-- encrypted (AES-256-GCM, TOKEN_ENCRYPTION_KEY, @repo/supabase/crypto).
--
-- A session stops being returned once it expires, is ended by the plugin, or
-- is revoked: by a newer session of the same instance, or by the instance
-- being revoked or getting another token or owner (trigger below).
--
-- Service-role only: RLS on, no policies, nothing granted to anon or
-- authenticated. The tables hold token hashes and session secrets.

-- Lets a cloud plugin instance reference its OBS instance together with the
-- owner (the foreign key below). "id" alone is already unique, so this adds
-- no rule to obs_instances.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'obs_instances_id_user_id_key' AND conrelid = 'public.obs_instances'::regclass
    ) THEN
        ALTER TABLE "public"."obs_instances"
            ADD CONSTRAINT "obs_instances_id_user_id_key" UNIQUE ("id", "user_id");
    END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS "public"."obs_plugin_instances" (
    "id" uuid NOT NULL DEFAULT gen_random_uuid(),
    "user_id" uuid NOT NULL,
    "kind" text NOT NULL,
    -- Home: the computer's name, from the plugin. Cloud: fixed.
    "name" text NOT NULL,
    -- Cloud only: the cloud OBS instance this token belongs to. Deleting the
    -- instance deletes this row and, through it, the sessions. The foreign
    -- key includes user_id: a cloud row can only have its OBS instance's
    -- owner, because a session gets that owner's output keys.
    "obs_instance_id" uuid,
    -- SHA-256 of the plugin token, 64 lowercase hex characters.
    "token_hash" text NOT NULL,
    "created_at" timestamptz NOT NULL DEFAULT now(),
    -- Moved by every session the token opens.
    "last_used_at" timestamptz,
    "last_ip" inet,
    "plugin_version" text,
    "os" text,
    -- Set = dead for good.
    "revoked_at" timestamptz,
    CONSTRAINT "obs_plugin_instances_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "obs_plugin_instances_token_hash_key" UNIQUE ("token_hash"),
    CONSTRAINT "obs_plugin_instances_obs_instance_id_key" UNIQUE ("obs_instance_id"),
    CONSTRAINT "obs_plugin_instances_kind_check" CHECK ("kind" IN ('home', 'cloud')),
    CONSTRAINT "obs_plugin_instances_kind_instance_check"
        CHECK (("kind" = 'cloud') = ("obs_instance_id" IS NOT NULL)),
    CONSTRAINT "obs_plugin_instances_name_check" CHECK (char_length("name") BETWEEN 1 AND 100),
    CONSTRAINT "obs_plugin_instances_token_hash_check" CHECK ("token_hash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "obs_plugin_instances_plugin_version_check"
        CHECK ("plugin_version" IS NULL OR char_length("plugin_version") <= 64),
    CONSTRAINT "obs_plugin_instances_os_check" CHECK ("os" IS NULL OR char_length("os") <= 64),
    CONSTRAINT "obs_plugin_instances_user_id_fkey" FOREIGN KEY ("user_id")
        REFERENCES "auth"."users"("id") ON DELETE CASCADE,
    CONSTRAINT "obs_plugin_instances_obs_instance_owner_fkey" FOREIGN KEY ("obs_instance_id", "user_id")
        REFERENCES "public"."obs_instances"("id", "user_id") ON UPDATE CASCADE ON DELETE CASCADE
);

ALTER TABLE "public"."obs_plugin_instances" OWNER TO "postgres";

-- Backs the user foreign key (account deletes) and the account's list.
CREATE INDEX IF NOT EXISTS "obs_plugin_instances_user_id_idx"
    ON "public"."obs_plugin_instances" USING btree ("user_id");

ALTER TABLE "public"."obs_plugin_instances" ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE "public"."obs_plugin_instances" FROM anon, authenticated;
GRANT ALL ON TABLE "public"."obs_plugin_instances" TO "service_role";

CREATE TABLE IF NOT EXISTS "public"."plugin_sessions" (
    "id" uuid NOT NULL DEFAULT gen_random_uuid(),
    -- The 64-bit session id on the wire, as 16 lowercase hex characters.
    "wire_id" text NOT NULL,
    "instance_id" uuid NOT NULL,
    "user_id" uuid NOT NULL,
    "secret_ciphertext" text NOT NULL,
    "secret_iv" text NOT NULL,
    "secret_tag" text NOT NULL,
    "protocol_version" smallint NOT NULL,
    -- The database clock: a restarted ingest node refuses sessions created
    -- before it started.
    "created_at" timestamptz NOT NULL DEFAULT now(),
    "expires_at" timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
    "ended_at" timestamptz,
    "revoked_at" timestamptz,
    "created_ip" inet,
    CONSTRAINT "plugin_sessions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "plugin_sessions_wire_id_key" UNIQUE ("wire_id"),
    CONSTRAINT "plugin_sessions_wire_id_check"
        CHECK ("wire_id" ~ '^[0-9a-f]{16}$' AND "wire_id" <> '0000000000000000'),
    CONSTRAINT "plugin_sessions_protocol_version_check" CHECK ("protocol_version" >= 1),
    CONSTRAINT "plugin_sessions_expires_at_check" CHECK ("expires_at" > "created_at"),
    CONSTRAINT "plugin_sessions_instance_id_fkey" FOREIGN KEY ("instance_id")
        REFERENCES "public"."obs_plugin_instances"("id") ON DELETE CASCADE,
    CONSTRAINT "plugin_sessions_user_id_fkey" FOREIGN KEY ("user_id")
        REFERENCES "auth"."users"("id") ON DELETE CASCADE
);

ALTER TABLE "public"."plugin_sessions" OWNER TO "postgres";

-- Backs the instance foreign key, and the "revoke this instance's open
-- sessions" updates.
CREATE INDEX IF NOT EXISTS "plugin_sessions_instance_id_idx"
    ON "public"."plugin_sessions" USING btree ("instance_id");
-- Backs the user foreign key (account deletes).
CREATE INDEX IF NOT EXISTS "plugin_sessions_user_id_idx"
    ON "public"."plugin_sessions" USING btree ("user_id");
-- Backs the daily purge of old sessions.
CREATE INDEX IF NOT EXISTS "plugin_sessions_expires_at_idx"
    ON "public"."plugin_sessions" USING btree ("expires_at");

ALTER TABLE "public"."plugin_sessions" ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE "public"."plugin_sessions" FROM anon, authenticated;
GRANT ALL ON TABLE "public"."plugin_sessions" TO "service_role";

-- Opens a session for a plugin instance: locks the instance row, checks it
-- still holds this token and is not revoked, revokes the instance's open
-- sessions, inserts the new one and notes the use on the instance, in one
-- transaction. Locking the instance serializes concurrent creates for one
-- instance, so at most one session per instance stays open, and a revoke or
-- a token change that lands between rest-api's token check and this call is
-- seen here. Returns no row when the instance is gone, revoked or has
-- another token. The owner comes from the instance row, never from the
-- caller. rest-api (service role) is the only caller.
CREATE OR REPLACE FUNCTION "public"."create_plugin_session"(
    "p_instance_id" uuid,
    "p_token_hash" text,
    "p_wire_id" text,
    "p_secret_ciphertext" text,
    "p_secret_iv" text,
    "p_secret_tag" text,
    "p_protocol_version" smallint,
    "p_created_ip" inet DEFAULT NULL,
    "p_lifetime_s" integer DEFAULT 86400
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
        (wire_id, instance_id, user_id, secret_ciphertext, secret_iv, secret_tag, protocol_version, created_ip, expires_at)
    VALUES
        (p_wire_id, p_instance_id, v_user_id, p_secret_ciphertext, p_secret_iv, p_secret_tag, p_protocol_version, p_created_ip,
         now() + p_lifetime_s * interval '1 second')
    RETURNING s.wire_id, s.expires_at;
END;
$$;

REVOKE ALL ON FUNCTION "public"."create_plugin_session"(uuid, text, text, text, text, text, smallint, inet, integer)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION "public"."create_plugin_session"(uuid, text, text, text, text, text, smallint, inet, integer)
    TO "service_role";

-- Renews one of the instance's sessions in place: expires_at becomes now()
-- plus the lifetime, so a session is never more than one lifetime ahead.
-- Only a session that is this instance's, not ended, not revoked, not yet
-- expired, and whose instance is not revoked. Returns no row otherwise, the
-- same for every case. The plan check is rest-api's, as in the node lookup.
-- rest-api (service role) is the only caller.
CREATE OR REPLACE FUNCTION "public"."renew_plugin_session"(
    "p_wire_id" text,
    "p_instance_id" uuid,
    "p_lifetime_s" integer
)
RETURNS TABLE ("wire_id" text, "expires_at" timestamptz)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    IF p_lifetime_s IS NULL OR p_lifetime_s < 60 OR p_lifetime_s > 86400 THEN
        RAISE EXCEPTION 'p_lifetime_s must be 60..86400 seconds' USING ERRCODE = '22023';
    END IF;

    RETURN QUERY
    UPDATE public.plugin_sessions AS s
    SET expires_at = now() + p_lifetime_s * interval '1 second'
    FROM public.obs_plugin_instances i
    WHERE s.wire_id = p_wire_id
      AND s.instance_id = p_instance_id
      AND s.ended_at IS NULL
      AND s.revoked_at IS NULL
      AND s.expires_at > now()
      AND i.id = s.instance_id
      AND i.revoked_at IS NULL
    RETURNING s.wire_id, s.expires_at;
END;
$$;

REVOKE ALL ON FUNCTION "public"."renew_plugin_session"(text, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION "public"."renew_plugin_session"(text, uuid, integer) TO "service_role";

-- Revokes a plugin instance for good: its token stops working and its open
-- sessions are revoked in the same statement (the trigger below), so an
-- ingest node stops serving them at its next lookup. With p_user_id only
-- that user's instance (the website's "revoke"); without it any instance
-- (obs-instance-manager stopping a container). True when the instance
-- exists (and is the user's), also when it was revoked before; false
-- otherwise. rest-api (service role) is the only caller.
CREATE OR REPLACE FUNCTION "public"."revoke_obs_plugin_instance"(
    "p_instance_id" uuid,
    "p_user_id" uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    PERFORM 1
    FROM public.obs_plugin_instances i
    WHERE i.id = p_instance_id
      AND (p_user_id IS NULL OR i.user_id = p_user_id)
    FOR UPDATE;
    IF NOT FOUND THEN
        RETURN false;
    END IF;

    UPDATE public.obs_plugin_instances i
    SET revoked_at = now()
    WHERE i.id = p_instance_id
      AND i.revoked_at IS NULL;

    -- The trigger did this when the update above revoked the instance. Run
    -- again for an instance that was revoked before, so "revoked instance,
    -- open session" can't outlive a call of this function.
    UPDATE public.plugin_sessions s
    SET revoked_at = now()
    WHERE s.instance_id = p_instance_id
      AND s.revoked_at IS NULL
      AND s.ended_at IS NULL;

    RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION "public"."revoke_obs_plugin_instance"(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION "public"."revoke_obs_plugin_instance"(uuid, uuid) TO "service_role";

-- A revoked instance, one that got another token or one that got another
-- owner revokes its open sessions: a session is tied to the token that
-- opened it and carries its owner. Fires for any writer, so a plain UPDATE
-- of the row can't leave a session open. Security invoker: only the service
-- role and postgres write this table, and both may write plugin_sessions.
CREATE OR REPLACE FUNCTION "public"."revoke_plugin_sessions_for_instance"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    UPDATE public.plugin_sessions s
    SET revoked_at = now()
    WHERE s.instance_id = NEW.id
      AND s.revoked_at IS NULL
      AND s.ended_at IS NULL;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "public"."revoke_plugin_sessions_for_instance"() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS "obs_plugin_instances_revoke_plugin_sessions" ON "public"."obs_plugin_instances";
CREATE TRIGGER "obs_plugin_instances_revoke_plugin_sessions"
    AFTER UPDATE OF "revoked_at", "token_hash", "user_id" ON "public"."obs_plugin_instances"
    FOR EACH ROW
    WHEN ((NEW."revoked_at" IS NOT NULL AND OLD."revoked_at" IS NULL)
          OR NEW."token_hash" IS DISTINCT FROM OLD."token_hash"
          OR NEW."user_id" IS DISTINCT FROM OLD."user_id")
    EXECUTE FUNCTION "public"."revoke_plugin_sessions_for_instance"();

-- Revoked is for good: revoked_at never goes back to NULL and never moves.
-- rest-api remembers a revoked token as dead for a few seconds and the
-- website shows when an instance was revoked; both rely on this. A cloud
-- OBS that needs a token again after its instance was revoked gets a new
-- row: delete the revoked one (its sessions go with it) and insert, in one
-- transaction.
CREATE OR REPLACE FUNCTION "public"."keep_obs_plugin_instance_revoked"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    RAISE EXCEPTION 'a revoked plugin instance stays revoked' USING ERRCODE = '23514';
END;
$$;

REVOKE ALL ON FUNCTION "public"."keep_obs_plugin_instance_revoked"() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS "obs_plugin_instances_keep_revoked" ON "public"."obs_plugin_instances";
CREATE TRIGGER "obs_plugin_instances_keep_revoked"
    BEFORE UPDATE OF "revoked_at" ON "public"."obs_plugin_instances"
    FOR EACH ROW
    WHEN (OLD."revoked_at" IS NOT NULL AND NEW."revoked_at" IS DISTINCT FROM OLD."revoked_at")
    EXECUTE FUNCTION "public"."keep_obs_plugin_instance_revoked"();

-- Deletes sessions that ended, were revoked or expired more than 7 days
-- ago, and returns how many. Nothing reads them after that; the 7 days are
-- for looking into a problem. Run daily by pg_cron (as postgres).
CREATE OR REPLACE FUNCTION "public"."purge_old_plugin_sessions"()
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_deleted integer;
BEGIN
    DELETE FROM public.plugin_sessions s
    WHERE s.expires_at < now() - interval '7 days'
       OR s.ended_at < now() - interval '7 days'
       OR s.revoked_at < now() - interval '7 days';
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION "public"."purge_old_plugin_sessions"() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION "public"."purge_old_plugin_sessions"() TO "service_role";

CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA "extensions";

SELECT cron.schedule(
    'purge-plugin-sessions',
    '23 3 * * *',
    $$ SELECT public.purge_old_plugin_sessions() $$
);
