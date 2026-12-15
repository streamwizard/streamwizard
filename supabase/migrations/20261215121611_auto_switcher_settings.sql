-- New auto scene switcher settings (SWIRL-486, design §17.6). Additive: the
-- old columns stay, and the old obs-auto-switcher keeps reading them until
-- phase 7. The web server actions write both sets.
--
--   preset                place preset (fixed, city, move, remote) or custom
--   custom_settings       the user's own numbers; kept when they go back to a
--                         preset. Validated in rest-api (@repo/schemas
--                         auto-switcher/settings), which resolves both into the
--                         numbers the switcher runs with.
--   live_scenes           [{uuid, name}], at most 20, the first is the primary
--   pinned_stream_key_id  the camera the switcher follows; one of the user's
--                         own keys (foreign key with user_id), cleared when
--                         the key is deleted
--
-- RLS: the owner policies on this table cover every column; the table-level
-- grants to authenticated and service_role cover the new columns too.

-- Lets the pin reference a key together with its owner. "id" alone is
-- already unique, so this adds no rule to ingest_stream_keys. Built in place,
-- like obs_instances_id_user_id_key (20261126120000): the table holds a few
-- keys per user.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'ingest_stream_keys_id_user_id_key' AND conrelid = 'public.ingest_stream_keys'::regclass
    ) THEN
        ALTER TABLE "public"."ingest_stream_keys"
            ADD CONSTRAINT "ingest_stream_keys_id_user_id_key" UNIQUE ("id", "user_id");
    END IF;
END;
$$;

ALTER TABLE "public"."obs_auto_switcher_configs"
    ADD COLUMN IF NOT EXISTS "preset" text NOT NULL DEFAULT 'move',
    ADD COLUMN IF NOT EXISTS "custom_settings" jsonb,
    ADD COLUMN IF NOT EXISTS "live_scenes" jsonb NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS "pinned_stream_key_id" uuid;

ALTER TABLE "public"."obs_auto_switcher_configs"
    DROP CONSTRAINT IF EXISTS "obs_auto_switcher_configs_preset_check",
    ADD CONSTRAINT "obs_auto_switcher_configs_preset_check"
        CHECK ("preset" IN ('fixed', 'city', 'move', 'remote', 'custom')),
    DROP CONSTRAINT IF EXISTS "obs_auto_switcher_configs_custom_settings_check",
    ADD CONSTRAINT "obs_auto_switcher_configs_custom_settings_check"
        CHECK ("custom_settings" IS NULL OR jsonb_typeof("custom_settings") = 'object'),
    DROP CONSTRAINT IF EXISTS "obs_auto_switcher_configs_live_scenes_check",
    ADD CONSTRAINT "obs_auto_switcher_configs_live_scenes_check"
        CHECK (jsonb_typeof("live_scenes") = 'array' AND jsonb_array_length("live_scenes") <= 20),
    -- MATCH SIMPLE: no pin, no check. A key of another user can't be pinned.
    -- Deleting the key clears only the pin, never user_id.
    DROP CONSTRAINT IF EXISTS "obs_auto_switcher_configs_pinned_stream_key_fkey",
    ADD CONSTRAINT "obs_auto_switcher_configs_pinned_stream_key_fkey"
        FOREIGN KEY ("pinned_stream_key_id", "user_id")
        REFERENCES "public"."ingest_stream_keys"("id", "user_id")
        ON DELETE SET NULL ("pinned_stream_key_id");

-- Backs the foreign key when a key is deleted. One row per switcher user, so
-- built in place.
CREATE INDEX IF NOT EXISTS "obs_auto_switcher_configs_pinned_stream_key_id_idx"
    ON "public"."obs_auto_switcher_configs" ("pinned_stream_key_id")
    WHERE "pinned_stream_key_id" IS NOT NULL;

-- The conversion of an old config (§17.6), the SQL twin of
-- convertLegacyConfig() in packages/schemas/src/auto-switcher/settings.ts.
-- Both are tested with the cases in legacy-cases.ts
-- (supabase/tests/database/auto_switcher_legacy_config.test.sql). Returns
-- {preset, custom_settings, live_scenes}. The `move` numbers below are
-- AUTO_SWITCHER_PRESET_SETTINGS.move. Kept until phase 7 removes the old
-- columns; nobody but the migration and the tests calls it.
CREATE OR REPLACE FUNCTION "public"."auto_switcher_legacy_config"(
    "p_mode" text,
    "p_sensitivity_preset" text,
    "p_advanced_thresholds" jsonb,
    "p_scene_live_uuid" text,
    "p_scene_live_name" text
) RETURNS jsonb
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
DECLARE
    t jsonb := CASE WHEN jsonb_typeof(p_advanced_thresholds) = 'object' THEN p_advanced_thresholds END;
    v_preset text;
    v_custom jsonb;
    v_rtt numeric;
BEGIN
    IF t IS NOT NULL THEN
        v_rtt := round(CASE WHEN jsonb_typeof(t->'rtt_max_ms') = 'number' THEN (t->>'rtt_max_ms')::numeric END);
        v_custom := jsonb_build_object(
            'low_bitrate_kbps', CASE WHEN jsonb_typeof(t->'bitrate_min_kbps') = 'number'
                THEN least(greatest(round((t->>'bitrate_min_kbps')::numeric), 0), 20000) ELSE 450 END,
            'min_fps', 12,
            'max_drop_pct', CASE WHEN jsonb_typeof(t->'loss_max_pct') = 'number'
                THEN least(greatest((t->>'loss_max_pct')::numeric, 0), 50) ELSE 3 END,
            'rtt_limit_ms', CASE WHEN v_rtt IS NULL OR v_rtt <= 0 THEN 0 ELSE least(greatest(v_rtt, 50), 10000) END,
            'fallback_after_s', least(greatest(coalesce(round(least(
                CASE WHEN jsonb_typeof(t->'bitrate_trigger_polls') = 'number' THEN (t->>'bitrate_trigger_polls')::numeric END,
                CASE WHEN jsonb_typeof(t->'rtt_trigger_polls') = 'number' THEN (t->>'rtt_trigger_polls')::numeric END,
                CASE WHEN jsonb_typeof(t->'loss_trigger_polls') = 'number' THEN (t->>'loss_trigger_polls')::numeric END
            )), 4), 1), 60),
            'offline_grace_s', CASE WHEN jsonb_typeof(t->'offline_timeout_seconds') = 'number'
                THEN least(greatest(round((t->>'offline_timeout_seconds')::numeric) - 4, 0), 60) ELSE 3 END,
            'recover_after_s', least(greatest(coalesce(round(greatest(
                CASE WHEN jsonb_typeof(t->'bitrate_recover_polls') = 'number' THEN (t->>'bitrate_recover_polls')::numeric END,
                CASE WHEN jsonb_typeof(t->'rtt_recover_polls') = 'number' THEN (t->>'rtt_recover_polls')::numeric END,
                CASE WHEN jsonb_typeof(t->'loss_recover_polls') = 'number' THEN (t->>'loss_recover_polls')::numeric END
            )), 6), 2), 300),
            'startup_after_s', least(greatest(coalesce(round(greatest(
                CASE WHEN jsonb_typeof(t->'bitrate_startup_polls') = 'number' THEN (t->>'bitrate_startup_polls')::numeric END,
                CASE WHEN jsonb_typeof(t->'rtt_startup_polls') = 'number' THEN (t->>'rtt_startup_polls')::numeric END,
                CASE WHEN jsonb_typeof(t->'loss_startup_polls') = 'number' THEN (t->>'loss_startup_polls')::numeric END
            )), 4), 1), 120),
            'min_scene_time_s', 8,
            'flap_backoff_max', 4
        );
    END IF;

    v_preset := CASE
        WHEN p_mode = 'advanced' AND t IS NOT NULL THEN 'custom'
        WHEN p_sensitivity_preset = 'fast' THEN 'city'
        WHEN p_sensitivity_preset = 'relaxed' THEN 'remote'
        ELSE 'move'
    END;

    RETURN jsonb_build_object(
        'preset', v_preset,
        'custom_settings', v_custom,
        -- Empty counts as missing, as in TypeScript.
        'live_scenes', CASE WHEN coalesce(p_scene_live_uuid, '') = '' THEN '[]'::jsonb
            ELSE jsonb_build_array(jsonb_build_object('uuid', p_scene_live_uuid, 'name', p_scene_live_name)) END
    );
END;
$$;

ALTER FUNCTION "public"."auto_switcher_legacy_config"(text, text, jsonb, text, text) OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."auto_switcher_legacy_config"(text, text, jsonb, text, text) FROM PUBLIC, "anon", "authenticated";

-- Backfill. One row per switcher user, so a single statement is fine.
UPDATE "public"."obs_auto_switcher_configs" AS c
SET "preset" = conv->>'preset',
    "custom_settings" = CASE WHEN conv->'custom_settings' = 'null'::jsonb THEN NULL ELSE conv->'custom_settings' END,
    "live_scenes" = conv->'live_scenes',
    -- The label pin becomes a key id where the label names exactly one of
    -- the user's active keys (sessions only come from active keys).
    "pinned_stream_key_id" = (
        SELECT CASE WHEN count(*) = 1 THEN (array_agg(k."id"))[1] END
        FROM "public"."ingest_stream_keys" k
        WHERE k."user_id" = c."user_id" AND k."is_active" AND k."label" = nullif(c."pinned_stream_key_label", '')
    )
FROM (
    SELECT "user_id", "public"."auto_switcher_legacy_config"(
        "mode", "sensitivity_preset", "advanced_thresholds", "scene_live_uuid", "scene_live_name") AS conv
    FROM "public"."obs_auto_switcher_configs"
) AS src
WHERE src."user_id" = c."user_id";
