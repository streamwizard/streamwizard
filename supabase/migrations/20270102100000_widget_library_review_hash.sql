-- A widget library approval covers exactly what the reviewer was shown.
--
-- * overlay_widget_library_entries.review_hash is a SHA-256 over the reviewed
--   content of an entry: title, description, tags and the source snapshot. The
--   database keeps it in step with the row (generated column).
-- * approve_widget_library_entry(entry, review_hash) approves a pending entry
--   only while its review_hash is still the one the review page loaded. An
--   entry that was re-submitted in between stays pending and is reviewed again.
--
-- web-admin approves through the function. Installing and the public library
-- are unchanged.

SET lock_timeout = '10s';

-- Immutable: the inputs are text, text[] and jsonb, whose JSON text does not
-- depend on any setting, and the database encoding is UTF8. (jsonb_build_array,
-- to_jsonb and convert_to are only marked stable because they take any type or
-- any encoding.) A generated column needs it to be.
CREATE OR REPLACE FUNCTION public.overlay_widget_library_review_hash(
  p_title text,
  p_description text,
  p_tags text[],
  p_source jsonb
)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        pg_catalog.jsonb_build_array(p_title, p_description, pg_catalog.to_jsonb(p_tags), p_source)::text,
        'UTF8'
      )
    ),
    'hex'
  );
$$;

-- The generated column calls it for whoever writes a row, so authors need it
-- too. It only hashes its own arguments.
REVOKE ALL ON FUNCTION public.overlay_widget_library_review_hash(text, text, text[], jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.overlay_widget_library_review_hash(text, text, text[], jsonb)
  TO authenticated, service_role;

-- Rewrites the table once; it holds one row per library submission.
ALTER TABLE public.overlay_widget_library_entries
  ADD COLUMN IF NOT EXISTS review_hash text NOT NULL
  GENERATED ALWAYS AS (
    public.overlay_widget_library_review_hash(title, description, tags, source)
  ) STORED;

COMMENT ON COLUMN public.overlay_widget_library_entries.review_hash IS
  'SHA-256 (hex) of the reviewed content: title, description, tags and source. Approval names the hash the reviewer saw.';

-- Security invoker: only the service role (web-admin) may run it, and it
-- writes with that role's own rights. The two BEFORE UPDATE triggers on the
-- table leave a service-role approval and its snapshot as they are.
CREATE OR REPLACE FUNCTION public.approve_widget_library_entry(p_entry_id uuid, p_review_hash text)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_approved boolean;
BEGIN
  -- One statement: when the author's edit commits first, the row is checked
  -- again with its new hash and no longer matches.
  UPDATE public.overlay_widget_library_entries
     SET is_approved = true
   WHERE id = p_entry_id
     AND NOT is_approved
     AND review_hash = p_review_hash
  RETURNING true INTO v_approved;
  RETURN coalesce(v_approved, false);
END;
$$;

REVOKE ALL ON FUNCTION public.approve_widget_library_entry(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_widget_library_entry(uuid, text) TO service_role;

RESET lock_timeout;
