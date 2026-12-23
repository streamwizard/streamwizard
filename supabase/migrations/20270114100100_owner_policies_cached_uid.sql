-- Owner policies read the caller's id once per statement.
--
-- (SELECT auth.uid()) is evaluated once and reused; a bare auth.uid() is
-- evaluated for every row. The comparison itself is unchanged, so the same
-- rows are visible and writable. Each policy keeps its name, command and role.

ALTER POLICY integrations_select ON public.integrations_discord
  USING ((SELECT auth.uid()) = user_id);

ALTER POLICY integrations_update ON public.integrations_discord
  USING ((SELECT auth.uid()) = user_id);

ALTER POLICY integrations_delete ON public.integrations_discord
  USING ((SELECT auth.uid()) = user_id);

ALTER POLICY "Users read own assets" ON public.user_assets
  USING ((SELECT auth.uid()) = user_id);

ALTER POLICY "Users read own storage usage" ON public.user_storage_usage
  USING ((SELECT auth.uid()) = user_id);
