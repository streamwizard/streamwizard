-- SW-540: RLS policies that ran a function per row, duplicate permissive
-- SELECT policies, updated_at triggers, and twitch_clip_syncs timestamps.
--
-- (select fn()) makes Postgres run fn once per statement (an initplan)
-- instead of once per row. The service_role branches on stream_events were
-- dead: service_role bypasses RLS.

-- 1. auth.uid() per row ------------------------------------------------------

ALTER POLICY integrations_select ON public.integrations_discord USING ((select auth.uid()) = user_id);
ALTER POLICY integrations_update ON public.integrations_discord USING ((select auth.uid()) = user_id);
ALTER POLICY integrations_delete ON public.integrations_discord USING ((select auth.uid()) = user_id);
ALTER POLICY "Users read own assets" ON public.user_assets USING ((select auth.uid()) = user_id);
ALTER POLICY "Users read own storage usage" ON public.user_storage_usage USING ((select auth.uid()) = user_id);

-- 2. user_owns_channel(col) per row --------------------------------------------
-- user_owns_channel is plpgsql, so it is never inlined; compare against the
-- caller's Twitch ids computed once instead. The ::text[] cast keeps
-- ANY on the array value, not on the subquery's rows.

-- TO authenticated: anon has no Twitch ids and no grant on integrations_twitch,
-- so it gets no policy (empty result) instead of a permission error.
ALTER POLICY "Users can view their own commands" ON public.commands TO authenticated
  USING (channel_id = ANY ((select public.get_user_twitch_ids())::text[]));
ALTER POLICY "Users can insert commands for their own channels" ON public.commands TO authenticated
  WITH CHECK (channel_id = ANY ((select public.get_user_twitch_ids())::text[]));
ALTER POLICY "Users can update their own commands" ON public.commands TO authenticated
  USING (channel_id = ANY ((select public.get_user_twitch_ids())::text[]))
  WITH CHECK (channel_id = ANY ((select public.get_user_twitch_ids())::text[]));
ALTER POLICY "Users can delete their own commands" ON public.commands TO authenticated
  USING (channel_id = ANY ((select public.get_user_twitch_ids())::text[]));

ALTER POLICY "Users can view their own stream viewer counts" ON public.stream_viewer_counts TO authenticated
  USING (broadcaster_id = ANY ((select public.get_user_twitch_ids())::text[]));
ALTER POLICY "Users can view their own vods" ON public.vods TO authenticated
  USING (broadcaster_id = ANY ((select public.get_user_twitch_ids())::text[]));
ALTER POLICY "Owners read own stream labels" ON public.stream_labels TO authenticated
  USING (broadcaster_id = ANY ((select public.get_user_twitch_ids())::text[]));

ALTER POLICY stream_events_select ON public.stream_events TO authenticated
  USING (broadcaster_id = ANY ((select public.get_user_twitch_ids())::text[]));
ALTER POLICY stream_events_insert ON public.stream_events TO authenticated
  WITH CHECK (broadcaster_id = ANY ((select public.get_user_twitch_ids())::text[]));
ALTER POLICY stream_events_update ON public.stream_events TO authenticated
  USING (broadcaster_id = ANY ((select public.get_user_twitch_ids())::text[]));
-- Allowed only service_role, which bypasses RLS anyway: users still can't delete.
DROP POLICY IF EXISTS stream_events_delete ON public.stream_events;

-- 3. One permissive policy per role and action -------------------------------

-- The ALL policy already allows reading with the same condition.
DROP POLICY IF EXISTS "Users read own state definitions" ON public.user_state_definitions;

-- Reading own state includes sys.* keys; writing does not. Split the ALL
-- policy so SELECT has one policy.
DROP POLICY IF EXISTS "Users write own non-system state" ON public.user_states;
CREATE POLICY "Users insert own non-system state" ON public.user_states FOR INSERT
  WITH CHECK ((select auth.uid()) = user_id AND key !~ '^sys\.');
CREATE POLICY "Users update own non-system state" ON public.user_states FOR UPDATE
  USING ((select auth.uid()) = user_id AND key !~ '^sys\.')
  WITH CHECK ((select auth.uid()) = user_id AND key !~ '^sys\.');
CREATE POLICY "Users delete own non-system state" ON public.user_states FOR DELETE
  USING ((select auth.uid()) = user_id AND key !~ '^sys\.');

DROP POLICY IF EXISTS "users can read own subscriptions" ON public.user_subscriptions;
DROP POLICY IF EXISTS "admins can manage all subscriptions" ON public.user_subscriptions;
CREATE POLICY "users read own subscriptions, admins all" ON public.user_subscriptions
  FOR SELECT TO authenticated
  USING ((select auth.uid()) = user_id OR (select public.is_strong_admin()));
CREATE POLICY "admins insert subscriptions" ON public.user_subscriptions
  FOR INSERT TO authenticated WITH CHECK ((select public.is_strong_admin()));
CREATE POLICY "admins update subscriptions" ON public.user_subscriptions
  FOR UPDATE TO authenticated
  USING ((select public.is_strong_admin())) WITH CHECK ((select public.is_strong_admin()));
CREATE POLICY "admins delete subscriptions" ON public.user_subscriptions
  FOR DELETE TO authenticated USING ((select public.is_strong_admin()));

-- 4. updated_at triggers ------------------------------------------------------
-- Code that sets updated_at sets it to now(), so the trigger changes nothing there.

CREATE OR REPLACE TRIGGER backup_poll_state_updated_at BEFORE UPDATE ON public.backup_poll_state FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER clip_folders_updated_at BEFORE UPDATE ON public.clip_folders FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER discord_log_event_settings_updated_at BEFORE UPDATE ON public.discord_log_event_settings FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER integrations_updated_at BEFORE UPDATE ON public.integrations FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER integrations_twitch_updated_at BEFORE UPDATE ON public.integrations_twitch FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER overlay_widget_instances_updated_at BEFORE UPDATE ON public.overlay_widget_instances FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER overlay_widgets_updated_at BEFORE UPDATE ON public.overlay_widgets FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER proxmox_vm_alert_settings_updated_at BEFORE UPDATE ON public.proxmox_vm_alert_settings FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER stream_labels_updated_at BEFORE UPDATE ON public.stream_labels FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER twitch_asset_cache_updated_at BEFORE UPDATE ON public.twitch_asset_cache FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER twitch_clip_syncs_updated_at BEFORE UPDATE ON public.twitch_clip_syncs FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER user_state_definitions_updated_at BEFORE UPDATE ON public.user_state_definitions FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER user_states_updated_at BEFORE UPDATE ON public.user_states FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER user_storage_usage_updated_at BEFORE UPDATE ON public.user_storage_usage FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER user_subscriptions_updated_at BEFORE UPDATE ON public.user_subscriptions FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER users_updated_at BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 5. twitch_clip_syncs timestamps ---------------------------------------------
-- Stored values were written as UTC (CURRENT_TIMESTAMP in a UTC session).

ALTER TABLE public.twitch_clip_syncs
  ALTER COLUMN created_at TYPE timestamptz USING created_at AT TIME ZONE 'UTC',
  ALTER COLUMN updated_at TYPE timestamptz USING updated_at AT TIME ZONE 'UTC';
