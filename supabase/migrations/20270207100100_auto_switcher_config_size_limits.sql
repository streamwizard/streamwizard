-- Size limits on what an auto switcher config row can hold. Each one sits
-- above what the settings form (packages/schemas/src/auto-switcher/form.ts)
-- and the hold controls check, so a save they accept is never refused here:
--
--   scene, source and key names and ids   app: 200 characters   here: 500
--   chat notice templates                 app: 400 characters   here: 500
--   advanced_thresholds, custom_settings  app: 13 and 10 numbers, under 1 KB as text   here: 4 KB
--   live_scenes                           app: 20 scenes of two 200-character strings   here: 64 KB
--
-- 64 KB is 20 scenes at the most bytes two 200-character strings can take as
-- JSON text. JSON is measured as text, which is what goes over the wire.
--
-- The form checks names and custom values only while the switcher is on;
-- these limits hold for every write.
--
-- NOT VALID: rows written from now on are checked, rows already stored are
-- not read by this migration.

ALTER TABLE public.obs_auto_switcher_configs
  ADD CONSTRAINT obs_auto_switcher_configs_text_length_check CHECK (
        (scene_live_uuid IS NULL OR char_length(scene_live_uuid) <= 500)
    AND (scene_live_name IS NULL OR char_length(scene_live_name) <= 500)
    AND (scene_degraded_uuid IS NULL OR char_length(scene_degraded_uuid) <= 500)
    AND (scene_degraded_name IS NULL OR char_length(scene_degraded_name) <= 500)
    AND (scene_offline_uuid IS NULL OR char_length(scene_offline_uuid) <= 500)
    AND (scene_offline_name IS NULL OR char_length(scene_offline_name) <= 500)
    AND (warning_source_uuid IS NULL OR char_length(warning_source_uuid) <= 500)
    AND (warning_source_name IS NULL OR char_length(warning_source_name) <= 500)
    AND (override_scene_uuid IS NULL OR char_length(override_scene_uuid) <= 500)
    AND (override_scene_name IS NULL OR char_length(override_scene_name) <= 500)
    AND (pinned_stream_key_label IS NULL OR char_length(pinned_stream_key_label) <= 500)
    AND char_length(chat_template_degraded) <= 500
    AND char_length(chat_template_offline) <= 500
    AND char_length(chat_template_recovered) <= 500
  ) NOT VALID;

ALTER TABLE public.obs_auto_switcher_configs
  ADD CONSTRAINT obs_auto_switcher_configs_json_size_check CHECK (
        (advanced_thresholds IS NULL OR octet_length(advanced_thresholds::text) <= 4096)
    AND (custom_settings IS NULL OR octet_length(custom_settings::text) <= 4096)
    AND octet_length(live_scenes::text) <= 65536
  ) NOT VALID;
