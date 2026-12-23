import "server-only";
import { createClient } from "@repo/supabase/next/server";
import { selectAutoSwitcherConfig, type AutoSwitcherConfigRow } from "@repo/supabase/queries/irl/auto-switcher";

/**
 * The signed-in user's auto switcher settings (RLS picks the row), or null
 * before their first save. Throws on a failed read: the pages would otherwise
 * show default settings, and saving those replaces the real ones.
 */
export async function getAutoSwitcherConfig(): Promise<AutoSwitcherConfigRow | null> {
  const { data, error } = await selectAutoSwitcherConfig(await createClient());
  if (error) throw error;
  return data;
}
