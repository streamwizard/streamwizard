-- SECURITY DEFINER functions skip RLS, so each one a client role can call is
-- an API of its own. This pins the list: a definer function is granted to a
-- client role only on purpose, and then it is added here, with its own test.
-- Trigger functions are left out: they cannot be called directly.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(2);

CREATE TEMP VIEW definer_functions AS
  SELECT p.oid, p.oid::regprocedure::text AS signature
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.prosecdef
    AND p.prorettype <> 'trigger'::regtype;

SELECT is_empty(
  $$SELECT signature FROM definer_functions
    WHERE has_function_privilege('authenticated', oid, 'EXECUTE')
      AND signature NOT IN (
        'check_user_role(text)',
        'is_strong_admin()',
        'check_product_access(text)',
        'get_product_access(text)',
        'link_discord_integration(text)',
        'increment_widget_installs(uuid)',
        'save_workflow_version(uuid,text,boolean,jsonb,integer,text,text,text,jsonb,uuid,text[],text[],integer,text)',
        'is_synced_clip(text)',
        'get_all_clips_with_folders()',
        'get_clips_by_folder(text)',
        -- The scoped clip browser: clips_with_folders.test.sql.
        'get_clips_with_folders(text,integer)',
        -- Clips per folder of the caller: gone_clips.test.sql.
        'get_clip_folder_clip_counts()',
        -- Reader comments: reader_comments.test.sql.
        'read_reader_comments(uuid,integer)',
        'post_reader_comment(uuid,uuid,text)',
        'delete_own_reader_comment(uuid)',
        'report_reader_comment(uuid)'
      )$$,
  'signed-in users can execute only the known security definer functions');

SELECT is_empty(
  $$SELECT signature FROM definer_functions
    WHERE has_function_privilege('anon', oid, 'EXECUTE')
      AND signature NOT IN (
        'check_product_access(text)',
        'get_product_access(text)',
        'increment_widget_installs(uuid)'
      )$$,
  'anon can execute only the known security definer functions');

SELECT * FROM finish();
ROLLBACK;
