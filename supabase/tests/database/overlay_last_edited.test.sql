-- "Last edited" of an overlay: moves with its elements and groups, not with
-- the favourite flag, and never for somebody else's overlay
-- (20270312110000_overlay_last_edited.sql).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(12);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('76200000-0000-4000-8000-0000000000a1', 'sw762-a@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.overlay_scenes (id, user_id, name, slug, updated_at) VALUES
  ('76200000-0000-4000-8000-0000000000a2', '76200000-0000-4000-8000-0000000000a1', 'Edited', 'sw762-a-aaaaaaaaaaaaaaaa', now()),
  ('76200000-0000-4000-8000-0000000000a3', '76200000-0000-4000-8000-0000000000a1', 'Other', 'sw762-b-aaaaaaaaaaaaaaaa', now() - interval '1 day');
INSERT INTO public.overlay_item_groups (id, scene_id, label) VALUES
  ('76200000-0000-4000-8000-0000000000b1', '76200000-0000-4000-8000-0000000000a2', 'Group');
INSERT INTO public.overlay_items (id, scene_id, type) VALUES
  ('76200000-0000-4000-8000-0000000000c1', '76200000-0000-4000-8000-0000000000a2', 'text_widget');

-- Runs p_what as the owner on an overlay last edited yesterday, and tells
-- whether the date moved. Everything here is one transaction, so now() stands
-- still; without its trigger the overlay can be put back to yesterday.
CREATE FUNCTION pg_temp.moves(p_what text) RETURNS boolean
LANGUAGE plpgsql AS $$
DECLARE
  v_moved boolean;
BEGIN
  ALTER TABLE public.overlay_scenes DISABLE TRIGGER set_overlay_scenes_updated_at;
  UPDATE public.overlay_scenes SET updated_at = now() - interval '1 day' WHERE id = '76200000-0000-4000-8000-0000000000a2';
  ALTER TABLE public.overlay_scenes ENABLE TRIGGER set_overlay_scenes_updated_at;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', '{"sub":"76200000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}', true);
  EXECUTE p_what;
  RESET ROLE;
  SELECT s.updated_at = now() INTO v_moved FROM public.overlay_scenes s WHERE s.id = '76200000-0000-4000-8000-0000000000a2';
  RETURN v_moved;
END;
$$;

SELECT ok(pg_temp.moves($$UPDATE public.overlay_items SET x = 5 WHERE id = '76200000-0000-4000-8000-0000000000c1'$$), 'a changed element is an edit');
SELECT ok(pg_temp.moves($$INSERT INTO public.overlay_items (id, scene_id, type) VALUES ('76200000-0000-4000-8000-0000000000c2', '76200000-0000-4000-8000-0000000000a2', 'text_widget')$$), 'so is a new one');
SELECT ok(pg_temp.moves($$DELETE FROM public.overlay_items WHERE id = '76200000-0000-4000-8000-0000000000c2'$$), 'and a removed one');
SELECT ok(pg_temp.moves($$UPDATE public.overlay_item_groups SET label = 'Renamed' WHERE id = '76200000-0000-4000-8000-0000000000b1'$$), 'and a renamed group');
SELECT ok(pg_temp.moves($$DELETE FROM public.overlay_item_groups WHERE id = '76200000-0000-4000-8000-0000000000b1'$$), 'and a removed group');
SELECT ok(pg_temp.moves($$UPDATE public.overlay_scenes SET name = 'Renamed' WHERE id = '76200000-0000-4000-8000-0000000000a2'$$), 'a new name still is');
SELECT ok(NOT pg_temp.moves($$UPDATE public.overlay_scenes SET is_favourite = true WHERE id = '76200000-0000-4000-8000-0000000000a2'$$), 'the favourite flag still isn''t');
SELECT ok(NOT pg_temp.moves($$SELECT 1$$), 'and looking changes nothing');
SELECT is((SELECT updated_at FROM public.overlay_scenes WHERE id = '76200000-0000-4000-8000-0000000000a3'), now() - interval '1 day', 'the other overlay kept its date');

UPDATE public.overlay_scenes SET updated_at = now() + interval '1 day' WHERE id = '76200000-0000-4000-8000-0000000000a2';
SELECT is((SELECT updated_at FROM public.overlay_scenes WHERE id = '76200000-0000-4000-8000-0000000000a2'), now(), 'no overlay was edited tomorrow');

SELECT ok(NOT has_function_privilege('authenticated', 'public.overlay_content_touches_scene()', 'EXECUTE'), 'nobody calls the trigger function directly');
SELECT lives_ok($$DELETE FROM public.overlay_scenes WHERE id = '76200000-0000-4000-8000-0000000000a2'$$, 'an overlay with elements can still be deleted');

SELECT * FROM finish();
ROLLBACK;
