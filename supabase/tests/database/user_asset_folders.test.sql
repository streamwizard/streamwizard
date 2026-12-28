-- Folders of the media library (20270228120000): users manage their own, a
-- folder is never its own ancestor, and deleting one moves its content up.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(33);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('af000000-0000-4000-8000-0000000000a1', 'folders-a@test.local', '{"provider":"email"}', '{}'),
  ('af000000-0000-4000-8000-0000000000b1', 'folders-b@test.local', '{"provider":"email"}', '{}');
-- A: Alerts > Raids > Big, Alerts > alerts (same name as its parent), Raids at the top.
INSERT INTO public.user_asset_folders (id, user_id, parent_folder_id, name) VALUES
  ('af000000-0000-4000-8000-0000000000a2', 'af000000-0000-4000-8000-0000000000a1', NULL, 'Alerts'),
  ('af000000-0000-4000-8000-0000000000a3', 'af000000-0000-4000-8000-0000000000a1', 'af000000-0000-4000-8000-0000000000a2', 'Raids'),
  ('af000000-0000-4000-8000-0000000000a4', 'af000000-0000-4000-8000-0000000000a1', 'af000000-0000-4000-8000-0000000000a3', 'Big'),
  ('af000000-0000-4000-8000-0000000000a5', 'af000000-0000-4000-8000-0000000000a1', 'af000000-0000-4000-8000-0000000000a2', 'alerts'),
  ('af000000-0000-4000-8000-0000000000a6', 'af000000-0000-4000-8000-0000000000a1', NULL, 'Raids'),
  ('af000000-0000-4000-8000-0000000000b2', 'af000000-0000-4000-8000-0000000000b1', NULL, 'Alerts');
INSERT INTO public.user_assets (id, user_id, key, file_name, mime_type, size_bytes, kind, status, folder_id) VALUES
  ('af000000-0000-4000-8000-0000000000f1', 'af000000-0000-4000-8000-0000000000a1', 'assets/af/a/one.png', 'one.png', 'image/png', 10, 'image', 'ready', 'af000000-0000-4000-8000-0000000000a2'),
  ('af000000-0000-4000-8000-0000000000f2', 'af000000-0000-4000-8000-0000000000a1', 'assets/af/a/two.png', 'two.png', 'image/png', 10, 'image', 'ready', 'af000000-0000-4000-8000-0000000000a4');

-- Grants -------------------------------------------------------------------------
SELECT ok(NOT has_function_privilege('anon', 'public.delete_user_asset_folder(uuid, uuid)', 'EXECUTE'),
  'anon cannot execute delete_user_asset_folder');
SELECT ok(NOT has_function_privilege('authenticated', 'public.delete_user_asset_folder(uuid, uuid)', 'EXECUTE'),
  'authenticated cannot execute delete_user_asset_folder (it takes any user id)');
SELECT ok(has_function_privilege('service_role', 'public.delete_user_asset_folder(uuid, uuid)', 'EXECUTE'),
  'the service role can execute delete_user_asset_folder');

-- Owner --------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"af000000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT results_eq('SELECT count(*)::int FROM public.user_asset_folders', ARRAY[5], 'the owner reads only their own folders');
SELECT lives_ok(
  $$INSERT INTO public.user_asset_folders (user_id, name) VALUES ('af000000-0000-4000-8000-0000000000a1', 'Sounds')$$,
  'the owner creates a folder');
SELECT lives_ok(
  $$UPDATE public.user_asset_folders SET name = 'Noise' WHERE name = 'Sounds'$$, 'and renames it');
SELECT throws_ok(
  $$INSERT INTO public.user_asset_folders (user_id, name) VALUES ('af000000-0000-4000-8000-0000000000a1', 'ALERTS')$$,
  '23505', NULL, 'one name per place, whatever its case, also at the top level');
SELECT throws_ok(
  $$INSERT INTO public.user_asset_folders (user_id, parent_folder_id, name)
    VALUES ('af000000-0000-4000-8000-0000000000a1', 'af000000-0000-4000-8000-0000000000a2', 'raids')$$,
  '23505', NULL, 'and inside a folder');
SELECT throws_ok(
  $$INSERT INTO public.user_asset_folders (user_id, name) VALUES ('af000000-0000-4000-8000-0000000000a1', repeat('a', 65))$$,
  '23514', NULL, 'a name has at most 64 characters');
SELECT throws_ok(
  $$INSERT INTO public.user_asset_folders (user_id, name) VALUES ('af000000-0000-4000-8000-0000000000a1', ' padded ')$$,
  '23514', NULL, 'and no spaces around it');
SELECT throws_ok(
  $$INSERT INTO public.user_asset_folders (user_id, name) VALUES ('af000000-0000-4000-8000-0000000000b1', 'Planted')$$,
  '42501', NULL, 'no folder for someone else');
SELECT throws_ok(
  $$INSERT INTO public.user_asset_folders (user_id, parent_folder_id, name)
    VALUES ('af000000-0000-4000-8000-0000000000a1', 'af000000-0000-4000-8000-0000000000b2', 'Inside B')$$,
  '23503', NULL, 'nor inside someone else''s folder');
SELECT throws_ok(
  $$UPDATE public.user_asset_folders SET user_id = 'af000000-0000-4000-8000-0000000000b1'$$,
  '42501', NULL, 'a folder cannot be given away');
SELECT throws_ok(
  $$UPDATE public.user_asset_folders SET parent_folder_id = 'af000000-0000-4000-8000-0000000000a4'
    WHERE id = 'af000000-0000-4000-8000-0000000000a2'$$,
  '23514', 'a media folder cannot be moved into itself', 'a folder cannot move below itself');
SELECT throws_ok(
  $$UPDATE public.user_asset_folders SET parent_folder_id = id WHERE id = 'af000000-0000-4000-8000-0000000000a2'$$,
  '23514', NULL, 'nor into itself');
SELECT throws_ok('DELETE FROM public.user_asset_folders', '42501', NULL, 'folders are not deleted directly');
SELECT throws_ok(
  $$UPDATE public.user_assets SET folder_id = NULL$$, '42501', NULL, 'file rows stay read-only');

-- Another user --------------------------------------------------------------------
SET LOCAL "request.jwt.claims" TO '{"sub":"af000000-0000-4000-8000-0000000000b1","role":"authenticated","aal":"aal1"}';
SELECT is_empty(
  $$WITH u AS (UPDATE public.user_asset_folders SET name = 'Mine' WHERE id = 'af000000-0000-4000-8000-0000000000a2' RETURNING 1) SELECT * FROM u$$,
  'another user changes nothing of A');
RESET ROLE;

SET LOCAL ROLE anon;
SET LOCAL "request.jwt.claims" TO '{"role":"anon"}';
SELECT throws_ok('SELECT 1 FROM public.user_asset_folders', '42501', NULL, 'anon reads no folders');
RESET ROLE;

-- The server ----------------------------------------------------------------------
SET LOCAL ROLE service_role;
SELECT throws_ok(
  $$UPDATE public.user_assets SET folder_id = 'af000000-0000-4000-8000-0000000000b2' WHERE id = 'af000000-0000-4000-8000-0000000000f1'$$,
  '23503', NULL, 'a file cannot go in someone else''s folder, not even by mistake of the server');
SELECT is(public.delete_user_asset_folder('af000000-0000-4000-8000-0000000000b1', 'af000000-0000-4000-8000-0000000000a2'),
  false, 'a folder of someone else is not found');
SELECT isnt_empty($$SELECT 1 FROM public.user_asset_folders WHERE id = 'af000000-0000-4000-8000-0000000000a2' AND name = 'Alerts'$$,
  'and stays as it was');
SELECT throws_ok($$SELECT public.delete_user_asset_folder(NULL, 'af000000-0000-4000-8000-0000000000a2')$$,
  '22004', NULL, 'a missing user is refused');

SELECT is(public.delete_user_asset_folder('af000000-0000-4000-8000-0000000000a1', 'af000000-0000-4000-8000-0000000000a2'),
  true, 'deleting a folder');
SELECT is_empty($$SELECT 1 FROM public.user_asset_folders WHERE id = 'af000000-0000-4000-8000-0000000000a2'$$, 'removes it');
SELECT results_eq($$SELECT folder_id FROM public.user_assets WHERE id = 'af000000-0000-4000-8000-0000000000f1'$$,
  ARRAY[NULL::uuid], 'its file moves up');
SELECT results_eq($$SELECT name, parent_folder_id FROM public.user_asset_folders WHERE id = 'af000000-0000-4000-8000-0000000000a3'$$,
  $$VALUES ('Raids (2)', NULL::uuid)$$, 'a subfolder whose name is taken there gets a number');
SELECT results_eq($$SELECT name, parent_folder_id FROM public.user_asset_folders WHERE id = 'af000000-0000-4000-8000-0000000000a5'$$,
  $$VALUES ('alerts', NULL::uuid)$$, 'one named like the folder itself keeps its name');
SELECT results_eq($$SELECT parent_folder_id FROM public.user_asset_folders WHERE id = 'af000000-0000-4000-8000-0000000000a4'$$,
  ARRAY['af000000-0000-4000-8000-0000000000a3'::uuid], 'deeper folders stay where they are');
SELECT is(public.delete_user_asset_folder('af000000-0000-4000-8000-0000000000a1', 'af000000-0000-4000-8000-0000000000a4'),
  true, 'deleting a nested folder');
SELECT results_eq($$SELECT folder_id FROM public.user_assets WHERE id = 'af000000-0000-4000-8000-0000000000f2'$$,
  ARRAY['af000000-0000-4000-8000-0000000000a3'::uuid], 'moves its file to the folder above');
RESET ROLE;

-- The account goes ------------------------------------------------------------------
SELECT lives_ok($$DELETE FROM auth.users WHERE id = 'af000000-0000-4000-8000-0000000000a1'$$, 'the account can be deleted');
SELECT is_empty($$SELECT 1 FROM public.user_asset_folders WHERE user_id = 'af000000-0000-4000-8000-0000000000a1'$$,
  'and its folders go with it');

SELECT * FROM finish();
ROLLBACK;
