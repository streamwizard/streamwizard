-- Every table a signed-in user can add rows to has a row cap, and every text or
-- JSON column they can fill has a size check (20270207120000, 20270207120100,
-- 20270222100200). The first part reads the catalog, so it also covers a table
-- added later; the second part tries the overlay limits as a user.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(47);

-- Every table ---------------------------------------------------------------------------

-- Tables and columns with a reason to have no limit of their own.
CREATE TEMP TABLE limit_exceptions (name text PRIMARY KEY, reason text NOT NULL);
INSERT INTO limit_exceptions VALUES
  ('workflow_plan_limits', 'only an admin can write it'),
  ('workflow_templates', 'only an admin can write it'),
  ('commands.channel_id', 'its policy takes the caller''s own channel id only'),
  ('pending_clips.broadcaster_id', 'its policy takes the caller''s own channel id only');

-- Tables with an INSERT or UPDATE policy for authenticated and a grant to go with it.
CREATE TEMP VIEW user_tables AS
SELECT c.oid, c.relname::text COLLATE "default" AS name, has_any_column_privilege('authenticated', c.oid, 'INSERT') AS takes_inserts
FROM pg_class c
WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
  AND c.relname NOT IN (SELECT e.name FROM limit_exceptions e)
  AND EXISTS (SELECT 1 FROM (VALUES ('INSERT', 'a'), ('UPDATE', 'w')) AS a(act, cmd)
    JOIN pg_policy p ON p.polrelid = c.oid AND p.polpermissive AND p.polcmd IN (a.cmd, '*')
      AND p.polroles && ARRAY[0::oid, (SELECT r.oid FROM pg_roles r WHERE r.rolname = 'authenticated')]
    WHERE has_any_column_privilege('authenticated', c.oid, a.act));

-- The number of rows is bounded by a cap trigger, or by a unique column that
-- points at the user or at another table on this list (one row per user, one
-- per overlay item).
CREATE TEMP VIEW without_row_cap AS
SELECT t.name FROM user_tables t
WHERE t.takes_inserts
  AND NOT EXISTS (SELECT 1 FROM pg_trigger g JOIN pg_proc f ON f.oid = g.tgfoid
    WHERE g.tgrelid = t.oid AND g.tgenabled = 'O' AND g.tgtype & 7 = 7 -- before insert, for each row
      AND f.proname IN ('enforce_owner_row_cap', 'enforce_user_state_key_cap', 'enforce_workflow_count_cap', 'number_quote'))
  AND NOT EXISTS (SELECT 1 FROM pg_index i
    JOIN pg_constraint k ON k.conrelid = i.indrelid AND k.contype = 'f' AND k.conkey = ARRAY[i.indkey[0]]
    WHERE i.indrelid = t.oid AND i.indisunique AND i.indnkeyatts = 1 AND i.indpred IS NULL
      AND (k.confrelid IN ('auth.users'::regclass, 'public.users'::regclass)
        OR k.confrelid IN (SELECT u.oid FROM user_tables u)));

-- A text, JSON or array column counts as limited when a check puts a maximum on
-- the length of that column, lists its values or matches a pattern that ends.
CREATE TEMP VIEW without_size_check AS
SELECT (t.name || '.' || a.attname) COLLATE "default" AS name
FROM user_tables t
JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
JOIN pg_type y ON y.oid = a.atttypid
WHERE (has_column_privilege('authenticated', t.oid, a.attnum, 'INSERT')
    OR has_column_privilege('authenticated', t.oid, a.attnum, 'UPDATE'))
  AND (y.typcategory = 'A' OR y.typname IN ('text', 'varchar', 'bytea', 'json', 'jsonb', 'xml', 'citext'))
  AND t.name || '.' || a.attname NOT IN (SELECT e.name FROM limit_exceptions e)
  AND NOT EXISTS (SELECT 1 FROM pg_constraint k
    WHERE k.conrelid = t.oid AND k.contype = 'c' AND a.attnum = ANY (k.conkey)
      AND pg_get_constraintdef(k.oid) ~ replace(
        '(length|pg_column_size)\([^<>=]*\mCOL\M[^<>=]*<=? \d|^CHECK \(\(COL (= ANY|= ''|~ ''\^[^*+]*\{\d+,\d+\}\$'')',
        'COL', a.attname));

SELECT is_empty('SELECT name FROM without_row_cap ORDER BY 1',
  'every table a user can add rows to has a row cap');
SELECT is_empty('SELECT name FROM without_size_check ORDER BY 1',
  'every text, JSON and array column a user can fill has a size check');
SELECT is_empty($$SELECT e.name FROM limit_exceptions e WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns c
    WHERE c.table_schema = 'public' AND e.name IN (c.table_name, c.table_name || '.' || c.column_name))$$,
  'every exception still exists');

-- What a new table without limits looks like to the two checks above.
CREATE TABLE public.limits_probe (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  note text CHECK (note <> ''),
  title text CHECK (char_length(title) > 0),
  label text,
  kind text,
  data jsonb,
  tags text[],
  CHECK (kind IS NOT NULL OR char_length(label) <= 100)
);
ALTER TABLE public.limits_probe ENABLE ROW LEVEL SECURITY;
CREATE POLICY limits_probe_own ON public.limits_probe TO authenticated USING ((SELECT auth.uid()) = user_id);
SELECT is_empty($$SELECT name FROM without_row_cap UNION ALL SELECT name FROM without_size_check$$,
  'a new table no user has a grant on needs no limits');
GRANT SELECT, INSERT, UPDATE, DELETE ON public.limits_probe TO authenticated;
SELECT results_eq('SELECT name FROM without_row_cap', ARRAY['limits_probe'],
  'a new table users can add rows to is named when it has no row cap');
SELECT results_eq('SELECT name FROM without_size_check ORDER BY 1',
  ARRAY['limits_probe.data', 'limits_probe.kind', 'limits_probe.note', 'limits_probe.tags', 'limits_probe.title'],
  'and so is each of its columns without a maximum length');

SELECT ok(NOT has_function_privilege('authenticated', 'public.enforce_overlay_config_size()', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.enforce_overlay_config_size()', 'EXECUTE'),
  'users cannot call the overlay size function');

-- Fixtures (as postgres) ------------------------------------------------------------------

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('c7850000-0000-4000-8000-0000000000a1', 'limits-a@test.local', '{"provider":"twitch"}',
   '{"provider_id":"9978500001","nickname":"limits_a"}'),
  ('c7850000-0000-4000-8000-0000000000b1', 'limits-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.overlay_scenes (id, user_id, name, slug) VALUES
  ('c7850000-0000-4000-8000-0000000000a2', 'c7850000-0000-4000-8000-0000000000a1', 'Full', 'full-aaaaaaaaaaaaaaaa'),
  ('c7850000-0000-4000-8000-0000000000a3', 'c7850000-0000-4000-8000-0000000000a1', 'Other', 'other-aaaaaaaaaaaaaaaa'),
  ('c7850000-0000-4000-8000-0000000000a4', 'c7850000-0000-4000-8000-0000000000a1', 'Past the cap', 'past-aaaaaaaaaaaaaaaa');
INSERT INTO public.overlay_items (id, scene_id, type)
  SELECT ('c7850000-0000-4000-9000-' || lpad(i::text, 12, '0'))::uuid, 'c7850000-0000-4000-8000-0000000000a2', 'text_widget'
  FROM generate_series(1, 499) i;
INSERT INTO public.overlay_items (scene_id, type)
  SELECT 'c7850000-0000-4000-8000-0000000000a4', 'text_widget' FROM generate_series(1, 502) i;
INSERT INTO public.overlay_item_groups (id, scene_id)
  SELECT ('c7850000-0000-4000-a000-' || lpad(i::text, 12, '0'))::uuid, 'c7850000-0000-4000-8000-0000000000a2'
  FROM generate_series(1, 999) i;
INSERT INTO public.overlay_widgets (id, user_id, name)
  SELECT ('c7850000-0000-4000-b000-' || lpad(i::text, 12, '0'))::uuid, 'c7850000-0000-4000-8000-0000000000a1', 'widget-' || i
  FROM generate_series(1, 51) i;

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"c7850000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

-- Overlay items ------------------------------------------------------------------------------

SELECT lives_ok($$INSERT INTO public.overlay_items (id, scene_id, type)
    VALUES ('c7850000-0000-4000-9000-000000000500', 'c7850000-0000-4000-8000-0000000000a2', 'text_widget')$$,
  'an overlay takes 500 items');
SELECT throws_ok($$INSERT INTO public.overlay_items (scene_id, type) VALUES ('c7850000-0000-4000-8000-0000000000a2', 'text_widget')$$,
  '23514', 'overlay_items row limit reached (500)', 'and refuses number 501');
SELECT lives_ok($$INSERT INTO public.overlay_items (id, scene_id, type, label)
    SELECT id, scene_id, type, 'Renamed' FROM public.overlay_items WHERE scene_id = 'c7850000-0000-4000-8000-0000000000a2'
    ON CONFLICT (id) DO UPDATE SET scene_id = EXCLUDED.scene_id, label = EXCLUDED.label$$,
  'a save of all 500 items still works');
SELECT lives_ok($$INSERT INTO public.overlay_items (id, scene_id, type)
    VALUES ('c7850000-0000-4000-9000-000000000999', 'c7850000-0000-4000-8000-0000000000a3', 'text_widget')$$,
  'another overlay has its own count');
SELECT throws_ok($$UPDATE public.overlay_items SET scene_id = 'c7850000-0000-4000-8000-0000000000a2'
    WHERE id = 'c7850000-0000-4000-9000-000000000999'$$,
  '23514', 'overlay_items row limit reached (500)', 'an item cannot move into a full overlay');
SELECT lives_ok($$UPDATE public.overlay_items SET scene_id = 'c7850000-0000-4000-8000-0000000000a3'
    WHERE id = 'c7850000-0000-4000-9000-000000000500'$$,
  'an item can move to an overlay with room');
SELECT lives_ok($$UPDATE public.overlay_items SET scene_id = scene_id, x = 10 WHERE scene_id = 'c7850000-0000-4000-8000-0000000000a4'$$,
  'an overlay that is past the cap already can still be edited');
SELECT throws_ok($$INSERT INTO public.overlay_items (scene_id, type) VALUES ('c7850000-0000-4000-8000-0000000000a4', 'text_widget')$$,
  '23514', 'overlay_items row limit reached (500)', 'but takes no new items');

SELECT throws_ok($$INSERT INTO public.overlay_items (scene_id, type, config)
    VALUES ('c7850000-0000-4000-8000-0000000000a3', 'text_widget', jsonb_build_object('text', repeat('a', 1048576)))$$,
  '23514', NULL, 'an item of 1 MB is refused, however well it compresses');
SELECT throws_ok($$UPDATE public.overlay_items SET config = jsonb_build_object('text', repeat('é', 524288))
    WHERE id = 'c7850000-0000-4000-9000-000000000999'$$,
  '23514', NULL, 'the size of an item is counted in bytes');
SELECT throws_ok($$UPDATE public.overlay_items SET label = repeat('a', 201) WHERE id = 'c7850000-0000-4000-9000-000000000999'$$,
  '23514', NULL, 'an item label stops at 200 characters');
SELECT throws_ok($$UPDATE public.overlay_items SET type = repeat('a', 101) WHERE id = 'c7850000-0000-4000-9000-000000000999'$$,
  '23514', NULL, 'an item type stops at 100 characters');

-- A whole overlay --------------------------------------------------------------------------------

SELECT lives_ok($$INSERT INTO public.overlay_items (id, scene_id, type, config)
    SELECT ('c7850000-0000-4000-9000-00000000100' || i)::uuid, 'c7850000-0000-4000-8000-0000000000a3', 'text_widget',
      jsonb_build_object('text', repeat('a', 1000000)) FROM generate_series(1, 4) i$$,
  'an overlay takes four items of just under 1 MB');
SELECT throws_ok($$INSERT INTO public.overlay_items (scene_id, type, config)
    VALUES ('c7850000-0000-4000-8000-0000000000a3', 'text_widget', jsonb_build_object('text', repeat('a', 200000)))$$,
  '23514', 'overlay_items size limit reached (4 MB per overlay)', 'its items stop at 4 MB together');
SELECT throws_ok($$UPDATE public.overlay_items SET config = jsonb_build_object('text', repeat('a', 200000))
    WHERE id = 'c7850000-0000-4000-9000-000000000999'$$,
  '23514', 'overlay_items size limit reached (4 MB per overlay)', 'also when an item that is there grows');
SELECT lives_ok($$UPDATE public.overlay_items SET x = x + 1 WHERE scene_id = 'c7850000-0000-4000-8000-0000000000a3'$$,
  'items of an overlay near the limit can still move');
SELECT lives_ok($$DELETE FROM public.overlay_items WHERE id = 'c7850000-0000-4000-9000-000000001001'$$,
  'and be deleted');
SELECT lives_ok($$INSERT INTO public.overlay_items (scene_id, type, config)
    VALUES ('c7850000-0000-4000-8000-0000000000a3', 'text_widget', jsonb_build_object('text', repeat('a', 200000)))$$,
  'which makes room');

-- Groups, overlays, placed widgets -------------------------------------------------------------------

SELECT lives_ok($$INSERT INTO public.overlay_item_groups (id, scene_id)
    VALUES ('c7850000-0000-4000-a000-000000001000', 'c7850000-0000-4000-8000-0000000000a2')$$,
  'an overlay takes 1000 groups, the old and the new ones of a save');
SELECT throws_ok($$INSERT INTO public.overlay_item_groups (id, scene_id)
    VALUES ('c7850000-0000-4000-a000-000000001001', 'c7850000-0000-4000-8000-0000000000a2')$$,
  '23514', 'overlay_item_groups row limit reached (1000)', 'and refuses number 1001');

SELECT lives_ok($$INSERT INTO public.overlay_scenes (user_id, name, slug)
    SELECT 'c7850000-0000-4000-8000-0000000000a1', 'Scene ' || i, 'scene-' || lpad(i::text, 16, '0') FROM generate_series(4, 500) i$$,
  'a user has room for 500 overlays');
SELECT throws_ok($$INSERT INTO public.overlay_scenes (user_id, name, slug)
    VALUES ('c7850000-0000-4000-8000-0000000000a1', 'Scene', 'scene-aaaaaaaaaaaaaaaa')$$,
  '23514', 'overlay_scenes row limit reached (500)', 'and not for number 501');
SELECT throws_ok($$UPDATE public.overlay_scenes SET name = repeat('a', 501) WHERE id = 'c7850000-0000-4000-8000-0000000000a2'$$,
  '23514', NULL, 'an overlay name stops at 500 characters');

SELECT lives_ok($$INSERT INTO public.overlay_widget_instances (overlay_item_id, widget_id, user_id, field_values)
    VALUES ('c7850000-0000-4000-9000-000000000001', 'c7850000-0000-4000-b000-000000000001', 'c7850000-0000-4000-8000-0000000000a1',
            jsonb_build_object('text', repeat('a', 1000000)))$$,
  'a placed widget takes field values of a full save request');
SELECT throws_ok($$UPDATE public.overlay_widget_instances SET field_values = jsonb_build_object('text', repeat('a', 1048576))$$,
  '23514', NULL, 'field values stop at 1 MB');
SELECT throws_ok($$UPDATE public.overlay_widget_instances SET widget_state = jsonb_build_object('text', repeat('a', 32768))$$,
  '23514', NULL, 'widget state stops at 32 KB');
SELECT throws_ok($$UPDATE public.overlay_widgets SET html = repeat('😀', 400000), js = repeat('😀', 400000), extra_css = repeat('😀', 400000)
    WHERE id = 'c7850000-0000-4000-b000-000000000001'$$,
  '23514', NULL, 'a widget''s source stops at 4 MB together');

-- Widget library -----------------------------------------------------------------------------------------

SELECT lives_ok($$INSERT INTO public.overlay_widget_library_entries (widget_id, user_id, title)
    SELECT ('c7850000-0000-4000-b000-' || lpad(i::text, 12, '0'))::uuid, 'c7850000-0000-4000-8000-0000000000a1', 'Widget ' || i
    FROM generate_series(1, 49) i$$,
  'a user submits 49 widgets to the library');
SELECT throws_ok($$INSERT INTO public.overlay_widget_library_entries (widget_id, user_id, title)
    VALUES ('c7850000-0000-4000-b000-000000000001', 'c7850000-0000-4000-8000-0000000000a1', 'Again')$$,
  '23514', 'overlay_widget_library_entries row limit reached (1)', 'a second entry for the same widget is refused');
SELECT lives_ok($$INSERT INTO public.overlay_widget_library_entries (widget_id, user_id, title)
    VALUES ('c7850000-0000-4000-b000-000000000050', 'c7850000-0000-4000-8000-0000000000a1', 'Widget 50')$$,
  'the 50th entry is stored');
SELECT throws_ok($$INSERT INTO public.overlay_widget_library_entries (widget_id, user_id, title)
    VALUES ('c7850000-0000-4000-b000-000000000051', 'c7850000-0000-4000-8000-0000000000a1', 'Widget 51')$$,
  '23514', 'overlay_widget_library_entries row limit reached (50)', 'and the 51st is refused');
SELECT throws_ok($$UPDATE public.overlay_widget_library_entries SET title = repeat('a', 201)$$, '23514', NULL, 'an entry title stops at 200 characters');
SELECT throws_ok($$UPDATE public.overlay_widget_library_entries SET description = repeat('a', 2001)$$, '23514', NULL,
  'an entry description stops at 2000 characters');
SELECT throws_ok($$UPDATE public.overlay_widget_library_entries SET tags = ARRAY[repeat('a', 1001)]$$, '23514', NULL,
  'entry tags stop at 1000 characters together');

-- State definitions, clips in folders, beta feedback ------------------------------------------------------

SELECT lives_ok($$INSERT INTO public.user_state_definitions (user_id, key)
    SELECT 'c7850000-0000-4000-8000-0000000000a1', 'counter_' || i FROM generate_series(1, 200) i$$,
  'a user defines 200 states');
SELECT throws_ok($$INSERT INTO public.user_state_definitions (user_id, key) VALUES ('c7850000-0000-4000-8000-0000000000a1', 'counter_201')$$,
  '23514', 'user_state_definitions row limit reached (200)', 'and not 201');
SELECT lives_ok($$INSERT INTO public.user_state_definitions (user_id, key, reset_policy)
    VALUES ('c7850000-0000-4000-8000-0000000000a1', 'counter_1', 'daily')
    ON CONFLICT (user_id, key) DO UPDATE SET reset_policy = EXCLUDED.reset_policy$$,
  'at the cap, a definition that exists can still be written');
SELECT throws_ok($$INSERT INTO public.obs_beta_feedback (user_id, responses)
    VALUES ('c7850000-0000-4000-8000-0000000000a1', jsonb_build_object('note', repeat('a', 262144)))$$,
  '23514', NULL, 'beta feedback stops at 256 KB per part');

RESET ROLE;
INSERT INTO public.clip_folders (id, user_id, name, href)
  VALUES ('c7850000-0000-4000-8000-0000000000f1', 'c7850000-0000-4000-8000-0000000000a1', 'Best', 'best');
INSERT INTO public.clips (user_id, twitch_clip_id, url, embed_url, broadcaster_id, broadcaster_name, creator_id, creator_name, title, created_at_twitch)
  SELECT 'c7850000-0000-4000-8000-0000000000a1', 'LimitsClip' || i, 'https://example.com', 'https://example.com', '9978500001', 'limits_a', '1', 'c', 't', now() FROM generate_series(1, 2) i;
INSERT INTO public.clip_folder_junction (clip_id, user_id, folder_id)
  SELECT 'filler-' || i, 'c7850000-0000-4000-8000-0000000000a1', 'c7850000-0000-4000-8000-0000000000f1' FROM generate_series(1, 99999) i;
SET LOCAL ROLE authenticated;
SELECT lives_ok($$INSERT INTO public.clip_folder_junction (clip_id, user_id, folder_id)
    VALUES ('LimitsClip1', 'c7850000-0000-4000-8000-0000000000a1', 'c7850000-0000-4000-8000-0000000000f1')$$,
  'a user files 100 000 clips in folders');
SELECT throws_ok($$INSERT INTO public.clip_folder_junction (clip_id, user_id, folder_id)
    VALUES ('LimitsClip2', 'c7850000-0000-4000-8000-0000000000a1', 'c7850000-0000-4000-8000-0000000000f1')$$,
  '23514', 'clip_folder_junction row limit reached (100000)', 'and not one more');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
