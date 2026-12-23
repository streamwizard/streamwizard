-- Thirteen security definer functions now run with an empty search_path, as
-- the rulebook asks, instead of `public`.
--
-- Each body already names every table, type and function it uses with its
-- schema (public.*, auth.uid()); everything else it calls is built in. So only
-- the setting changes: no body is replaced, and what each function does stays
-- the same. delete_orphaned_clips reads its statement's transition table
-- (old_rows), which is found by name without a schema.

ALTER FUNCTION public.check_user_role(text) SET search_path = '';
ALTER FUNCTION public.check_user_role(uuid, text) SET search_path = '';
ALTER FUNCTION public.apply_user_asset_usage_delta() SET search_path = '';
ALTER FUNCTION public.emit_platform_event(text, uuid, uuid, jsonb) SET search_path = '';
ALTER FUNCTION public.platform_event_identity(uuid) SET search_path = '';
ALTER FUNCTION public.emit_twitch_token_refresh_failed(text, text, integer) SET search_path = '';
ALTER FUNCTION public.purge_platform_event_message_text() SET search_path = '';
ALTER FUNCTION public.log_discord_integration_change() SET search_path = '';
ALTER FUNCTION public.log_clip_sync_change() SET search_path = '';
ALTER FUNCTION public.log_feedback_submitted() SET search_path = '';
ALTER FUNCTION public.anonymise_ticket_answers() SET search_path = '';
ALTER FUNCTION public.archive_ticket_message(uuid, jsonb, boolean, boolean) SET search_path = '';
ALTER FUNCTION public.delete_orphaned_clips() SET search_path = '';
