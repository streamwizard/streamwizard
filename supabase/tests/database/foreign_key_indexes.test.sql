-- Every foreign key in public has an index that starts with one of its
-- columns, so deleting or re-keying the row it points to is a lookup and not
-- a read of the whole table (20270114120000 to 20270114121000 add the eleven
-- that were missing). An index limited to rows where the column is set counts:
-- a foreign key lookup never searches for NULL.
-- Run: supabase test db --local
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(2);

CREATE TEMP VIEW foreign_keys_without_index AS
  SELECT c.conrelid::regclass::text || '.' || c.conname AS foreign_key
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  WHERE c.contype = 'f'
    AND t.relnamespace = 'public'::regnamespace
    AND NOT EXISTS (
      SELECT 1
      FROM pg_index i
      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
      WHERE i.indrelid = c.conrelid
        AND i.indisvalid
        AND i.indkey[0] = ANY (c.conkey)
        AND (i.indpred IS NULL
             OR pg_get_expr(i.indpred, i.indrelid) = '(' || quote_ident(a.attname) || ' IS NOT NULL)')
    );

SELECT is_empty('SELECT foreign_key FROM foreign_keys_without_index ORDER BY 1',
  'every foreign key in public has an index on its column');

SELECT results_eq(
  $$SELECT c.relname::text COLLATE "default" FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indisvalid AND i.indpred IS NOT NULL AND c.relnamespace = 'public'::regnamespace
      AND c.relname IN ('cms_assets_created_by_idx', 'cms_comments_created_by_idx', 'cms_comments_resolved_by_idx',
        'cms_content_created_by_idx', 'cms_content_scheduled_by_idx', 'cms_content_updated_by_idx',
        'cms_preview_tokens_created_by_idx', 'cms_revisions_created_by_idx', 'discord_announcements_created_by_idx',
        'discord_settings_audit_changed_by_idx', 'user_subscriptions_granted_by_idx')
    ORDER BY 1$$,
  ARRAY['cms_assets_created_by_idx', 'cms_comments_created_by_idx', 'cms_comments_resolved_by_idx',
    'cms_content_created_by_idx', 'cms_content_scheduled_by_idx', 'cms_content_updated_by_idx',
    'cms_preview_tokens_created_by_idx', 'cms_revisions_created_by_idx', 'discord_announcements_created_by_idx',
    'discord_settings_audit_changed_by_idx', 'user_subscriptions_granted_by_idx'],
  'the account columns of the CMS, Discord and subscription tables are indexed where set');

SELECT * FROM finish();
ROLLBACK;
