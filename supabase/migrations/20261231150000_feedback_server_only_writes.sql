-- feedback is written by the server only. The one query that stores feedback
-- (createFeedback in @repo/supabase) uses the service role, and no app edits
-- or deletes feedback with a user session, so the browser role keeps SELECT
-- (a user's own rows; every row for a strong-session admin) and loses the rest.

DROP POLICY IF EXISTS "feedback_insert" ON public.feedback;
DROP POLICY IF EXISTS "feedback_update" ON public.feedback;
DROP POLICY IF EXISTS "feedback_delete" ON public.feedback;

REVOKE INSERT, UPDATE, DELETE ON public.feedback FROM authenticated;
