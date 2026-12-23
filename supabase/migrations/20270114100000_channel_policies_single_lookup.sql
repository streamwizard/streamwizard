-- Channel-keyed tables look the caller's channel up once per statement.
--
-- These policies called public.user_owns_channel(<column>) for every row. The
-- lookup now sits in a scalar sub-select, which Postgres runs once and then
-- compares with the column, so the broadcaster index on each table is used.
--
-- Who sees and writes which rows is unchanged: an account has at most one
-- channel (integrations_twitch.user_id is unique), so "the column is one of
-- the caller's channels" and "the column is the caller's channel" are the same
-- test. A caller without a channel gets NULL and matches nothing, as before.
-- Each policy keeps its name, command and role.

ALTER POLICY "Users can view their own vods" ON public.vods
  USING (broadcaster_id = (SELECT public.jwt_broadcaster_id()));

ALTER POLICY "Users can view their own stream viewer counts" ON public.stream_viewer_counts
  USING (broadcaster_id = (SELECT public.jwt_broadcaster_id()));

ALTER POLICY "Owners read own stream labels" ON public.stream_labels
  USING (broadcaster_id = (SELECT public.jwt_broadcaster_id()));

-- The service-role leg stays as it was.
ALTER POLICY system_events_select ON public.system_events
  USING (
    ((SELECT auth.jwt()) ->> 'role') = 'service_role'
    OR broadcaster_id = (SELECT public.jwt_broadcaster_id())
  );

ALTER POLICY "Users can view their own commands" ON public.commands
  USING (channel_id = (SELECT public.jwt_broadcaster_id()));

ALTER POLICY "Users can insert commands for their own channels" ON public.commands
  WITH CHECK (channel_id = (SELECT public.jwt_broadcaster_id()));

ALTER POLICY "Users can update their own commands" ON public.commands
  USING (channel_id = (SELECT public.jwt_broadcaster_id()))
  WITH CHECK (channel_id = (SELECT public.jwt_broadcaster_id()));

ALTER POLICY "Users can delete their own commands" ON public.commands
  USING (channel_id = (SELECT public.jwt_broadcaster_id()));

-- pending_clips already compared with the caller's channel, once per row.
ALTER POLICY "Enable users to view their own data only" ON public.pending_clips
  USING (broadcaster_id = (SELECT public.jwt_broadcaster_id()));

ALTER POLICY "user can insert pending_clips" ON public.pending_clips
  WITH CHECK (broadcaster_id = (SELECT public.jwt_broadcaster_id()));
