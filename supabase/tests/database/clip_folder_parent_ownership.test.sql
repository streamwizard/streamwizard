-- A clip folder's parent belongs to the same user, a folder is never its own
-- ancestor, and deleting a folder deletes its subfolders (20261231140100).
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(17);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data) VALUES
  ('5c100000-0000-4000-8000-0000000000a1', 'sw-folders-a@test.local', '{"provider":"email"}', '{}'),
  ('5c100000-0000-4000-8000-0000000000b1', 'sw-folders-b@test.local', '{"provider":"email"}', '{}');
INSERT INTO public.clip_folders (id, user_id, name, href) VALUES
  ('5c100000-0000-4000-8000-0000000000a2', '5c100000-0000-4000-8000-0000000000a1', 'A root', 'a-root'),
  ('5c100000-0000-4000-8000-0000000000b2', '5c100000-0000-4000-8000-0000000000b1', 'B root', 'b-root');

SELECT ok(NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.clip_folders_no_cycle()'::regprocedure),
  'the loop check is security invoker');

-- User A -------------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub":"5c100000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}';

SELECT lives_ok(
  $$INSERT INTO public.clip_folders (id, user_id, name, href, parent_folder_id) VALUES
      ('5c100000-0000-4000-8000-0000000000a3', '5c100000-0000-4000-8000-0000000000a1', 'A child', 'a-root/a-child', '5c100000-0000-4000-8000-0000000000a2'),
      ('5c100000-0000-4000-8000-0000000000a4', '5c100000-0000-4000-8000-0000000000a1', 'A grandchild', 'a-root/a-child/a-grandchild', '5c100000-0000-4000-8000-0000000000a3')$$,
  'a user nests folders inside their own');
SELECT throws_ok(
  $$INSERT INTO public.clip_folders (user_id, name, href, parent_folder_id)
    VALUES ('5c100000-0000-4000-8000-0000000000a1', 'under B', 'b-root/under-b', '5c100000-0000-4000-8000-0000000000b2')$$,
  '23503', NULL, 'a folder cannot be created inside another user''s folder');
SELECT throws_ok(
  $$UPDATE public.clip_folders SET parent_folder_id = '5c100000-0000-4000-8000-0000000000b2'
    WHERE id = '5c100000-0000-4000-8000-0000000000a3'$$,
  '23503', NULL, 'a folder cannot be moved into another user''s folder');
SELECT throws_ok(
  $$INSERT INTO public.clip_folders (id, user_id, name, href, parent_folder_id)
    VALUES ('5c100000-0000-4000-8000-0000000000a9', '5c100000-0000-4000-8000-0000000000a1', 'self', 'self', '5c100000-0000-4000-8000-0000000000a9')$$,
  '23514', NULL, 'a folder cannot be created as its own parent');
SELECT throws_ok(
  $$UPDATE public.clip_folders SET parent_folder_id = id WHERE id = '5c100000-0000-4000-8000-0000000000a2'$$,
  '23514', NULL, 'a folder cannot be made its own parent');
SELECT throws_ok(
  $$UPDATE public.clip_folders SET parent_folder_id = '5c100000-0000-4000-8000-0000000000a4'
    WHERE id = '5c100000-0000-4000-8000-0000000000a2'$$,
  '23514', 'a clip folder cannot be moved into itself', 'a folder cannot be moved below its own subfolder');
SELECT lives_ok(
  $$UPDATE public.clip_folders SET parent_folder_id = '5c100000-0000-4000-8000-0000000000a2', href = 'a-root/a-grandchild'
    WHERE id = '5c100000-0000-4000-8000-0000000000a4'$$,
  'a folder can be moved elsewhere in the user''s own tree');
SELECT lives_ok(
  $$UPDATE public.clip_folders SET parent_folder_id = NULL, href = 'a-grandchild' WHERE id = '5c100000-0000-4000-8000-0000000000a4'$$,
  'a folder can be moved to the top level');
SELECT lives_ok(
  $$UPDATE public.clip_folders SET name = 'A root renamed' WHERE id = '5c100000-0000-4000-8000-0000000000a2'$$,
  'renaming a folder is not affected');

-- 32 levels below a new top-level folder is fine, the 33rd is refused.
SELECT lives_ok(
  $$WITH RECURSIVE chain(n, id, parent) AS (
      SELECT 0, '5c100000-0000-4000-8000-000000000d00'::uuid, NULL::uuid
      UNION ALL
      SELECT n + 1, ('5c100000-0000-4000-8000-000000000d' || lpad((n + 1)::text, 2, '0'))::uuid, id FROM chain WHERE n < 32
    )
    INSERT INTO public.clip_folders (id, user_id, name, href, parent_folder_id)
    SELECT id, '5c100000-0000-4000-8000-0000000000a1', 'deep ' || n, 'deep-' || n, parent FROM chain ORDER BY n$$,
  'folders nest 32 deep');
SELECT throws_ok(
  $$INSERT INTO public.clip_folders (user_id, name, href, parent_folder_id)
    VALUES ('5c100000-0000-4000-8000-0000000000a1', 'too deep', 'too-deep', '5c100000-0000-4000-8000-000000000d32')$$,
  '23514', 'clip folders nest at most 32 deep', 'the 33rd level is refused');

-- Deleting a folder takes its subfolders, and only those -------------------------------------
SELECT lives_ok($$DELETE FROM public.clip_folders WHERE id = '5c100000-0000-4000-8000-0000000000a2'$$,
  'a folder with subfolders is deleted in one statement');
SELECT is_empty($$SELECT 1 FROM public.clip_folders WHERE id = '5c100000-0000-4000-8000-0000000000a3'$$,
  'its subfolder went with it');
SELECT isnt_empty($$SELECT 1 FROM public.clip_folders WHERE id = '5c100000-0000-4000-8000-0000000000a4'$$,
  'a folder that was moved out stays');

-- User B, and deleting every folder of a user -----------------------------------------------------------
RESET ROLE;
SELECT isnt_empty($$SELECT 1 FROM public.clip_folders WHERE id = '5c100000-0000-4000-8000-0000000000b2'$$,
  'another user''s folders are untouched');
SELECT lives_ok($$DELETE FROM public.clip_folders WHERE user_id = '5c100000-0000-4000-8000-0000000000a1'$$,
  'all of a user''s folders, nested ones included, are deleted in one statement (as delete_user_data does)');

SELECT * FROM finish();
ROLLBACK;
