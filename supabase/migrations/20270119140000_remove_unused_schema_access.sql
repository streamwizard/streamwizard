-- Functions nothing calls and tables no app uses with a user session.
--
-- * add_clip_to_folder and remove_clip_from_folder compare a clip's text id
--   with a uuid argument and are called by no app; folders are filled through
--   clip_folder_junction. create_workflow_trigger writes to a table that does
--   not exist and no trigger uses it.
-- * pending_clips: nothing reads the queue, and the dashboard no longer adds
--   to it. Browser roles lose their access; the service role keeps it for the
--   data export and account deletion.
-- * testimonials: no app reads or writes it apart from the data export and
--   account deletion, which use the service role. Browser roles lose their
--   access.
--
-- No rows are read or written and no table or column is dropped here.

SET lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.add_clip_to_folder(uuid, uuid);
DROP FUNCTION IF EXISTS public.remove_clip_from_folder(uuid, uuid);
DROP FUNCTION IF EXISTS public.create_workflow_trigger();

-- Service-role-only from here on: row-level security stays on, with no policies.
DROP POLICY IF EXISTS "Enable users to view their own data only" ON public.pending_clips;
DROP POLICY IF EXISTS "user can insert pending_clips" ON public.pending_clips;
REVOKE ALL ON TABLE public.pending_clips FROM anon, authenticated;

DROP POLICY IF EXISTS "Enable read access for all users" ON public.testimonials;
REVOKE ALL ON TABLE public.testimonials FROM anon, authenticated;
