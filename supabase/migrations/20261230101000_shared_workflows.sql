-- SW-557 Workflows streamers share in the public library.
--
-- One row per shared workflow, with two sides: what is in the library now
-- (null until an admin approves it) and what waits for review (null when
-- nothing does). A change goes through review again, and the library keeps
-- showing the approved side meanwhile.
--
-- Makers read their own row. Every write is the service role's: the contents
-- are cleaned on the server before they are stored (@repo/workflows/library),
-- and other people only get the approved side, through the server.
-- The row goes with the workflow and with the account.

CREATE TABLE IF NOT EXISTS public.shared_workflows (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  workflow_id         uuid NOT NULL UNIQUE REFERENCES public.workflows (id) ON DELETE CASCADE,
  -- Its address in the library. Set on the first approval, then kept.
  slug                text UNIQUE CHECK (slug ~ '^[a-z0-9-]{1,80}$'),
  -- The maker's own choice, off unless they switch it on. Doesn't need review.
  show_maker          boolean NOT NULL DEFAULT false,

  -- In the library now.
  name                text CHECK (char_length(name) BETWEEN 1 AND 100),
  description         text CHECK (char_length(description) BETWEEN 1 AND 500),
  content             jsonb CHECK (jsonb_typeof(content) = 'object' AND pg_column_size(content) <= 262144),
  -- The workflow's version it was made from.
  version             integer CHECK (version >= 1),
  published_at        timestamptz,

  -- Waiting for review.
  pending_name        text CHECK (char_length(pending_name) BETWEEN 1 AND 100),
  pending_description text CHECK (char_length(pending_description) BETWEEN 1 AND 500),
  pending_content     jsonb CHECK (jsonb_typeof(pending_content) = 'object' AND pg_column_size(pending_content) <= 262144),
  pending_version     integer CHECK (pending_version >= 1),
  -- New on every submit, so an admin can only approve what they looked at.
  submission_id       uuid,
  submitted_at        timestamptz,

  -- Why the last submission was refused or the workflow was taken out, for the maker.
  review_note         text CHECK (char_length(review_note) BETWEEN 1 AND 500),
  reviewed_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT shared_workflows_published_check CHECK (
    num_nonnulls(name, description, content, version, published_at) IN (0, 5) AND (published_at IS NULL OR slug IS NOT NULL)
  ),
  CONSTRAINT shared_workflows_pending_check CHECK (
    num_nonnulls(pending_name, pending_description, pending_content, pending_version, submission_id, submitted_at) IN (0, 6)
  )
);

CREATE INDEX IF NOT EXISTS shared_workflows_user_id_idx ON public.shared_workflows (user_id);
CREATE INDEX IF NOT EXISTS shared_workflows_published_idx ON public.shared_workflows (published_at DESC) WHERE published_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS shared_workflows_submitted_idx ON public.shared_workflows (submitted_at) WHERE submitted_at IS NOT NULL;

CREATE OR REPLACE TRIGGER shared_workflows_updated_at
  BEFORE UPDATE ON public.shared_workflows
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.shared_workflows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.shared_workflows FROM anon, authenticated;
GRANT SELECT ON public.shared_workflows TO authenticated;

CREATE POLICY "makers read what they share"
  ON public.shared_workflows FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- Sends a workflow for review, or replaces what already waits. False when it
-- isn't this user's workflow, or it was saved again since the maker looked at
-- the version they send.
CREATE OR REPLACE FUNCTION public.submit_shared_workflow(
  p_user_id uuid,
  p_workflow_id uuid,
  p_version integer,
  p_name text,
  p_description text,
  p_content jsonb,
  p_show_maker boolean
)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.shared_workflows AS s
    (user_id, workflow_id, show_maker, pending_name, pending_description, pending_content, pending_version, submission_id, submitted_at)
  SELECT w.user_id, w.id, p_show_maker, p_name, p_description, p_content, p_version, gen_random_uuid(), now()
  FROM public.workflows w
  WHERE w.id = p_workflow_id AND w.user_id = p_user_id AND w.current_version = p_version
  ON CONFLICT (workflow_id) DO UPDATE
    SET show_maker = excluded.show_maker,
        pending_name = excluded.pending_name,
        pending_description = excluded.pending_description,
        pending_content = excluded.pending_content,
        pending_version = excluded.pending_version,
        submission_id = excluded.submission_id,
        submitted_at = excluded.submitted_at,
        review_note = NULL,
        reviewed_at = NULL;
  RETURN FOUND;
END;
$$;

-- Puts a submission in the library. Null when it changed or went away since
-- the admin opened it, else its slug: the given one the first time.
CREATE OR REPLACE FUNCTION public.approve_shared_workflow(p_id uuid, p_submission_id uuid, p_slug text)
RETURNS text
LANGUAGE sql
SET search_path = ''
AS $$
  UPDATE public.shared_workflows s
  SET slug = coalesce(s.slug, p_slug),
      name = s.pending_name,
      description = s.pending_description,
      content = s.pending_content,
      version = s.pending_version,
      published_at = now(),
      pending_name = NULL,
      pending_description = NULL,
      pending_content = NULL,
      pending_version = NULL,
      submission_id = NULL,
      submitted_at = NULL,
      review_note = NULL,
      reviewed_at = now()
  WHERE s.id = p_id AND s.submission_id = p_submission_id
  RETURNING s.slug;
$$;

REVOKE ALL ON FUNCTION public.submit_shared_workflow(uuid, uuid, integer, text, text, jsonb, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.approve_shared_workflow(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_shared_workflow(uuid, uuid, integer, text, text, jsonb, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_shared_workflow(uuid, uuid, text) TO service_role;
