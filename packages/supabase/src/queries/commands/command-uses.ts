import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

/** How often a command was used on one day (UTC, "2027-03-16") and platform. */
export type CommandUses = { command_id: string; platform: "twitch" | "discord"; day: string; uses: number };

/** Adds to the totals. Service role only. A command that is gone is left out. */
export async function addCommandUses(client: DBClient, uses: readonly CommandUses[]): Promise<void> {
  const { error } = await client.rpc("add_chat_command_uses", { p_uses: uses.map((use) => ({ ...use })) });
  if (error) throw error;
}

/** The last 12 months, and the last 30 days of those. */
export type UseTotals = { year: number; month: number };

/** Per command id. One that wasn't used in the last 12 months isn't in it. */
export async function countCommandUses(client: DBClient, userId: string): Promise<Map<string, UseTotals>> {
  const { data, error } = await client.rpc("count_chat_command_uses", { p_user_id: userId });
  if (error) throw error;
  return new Map(data.map(({ command_id, last_year, last_month }) => [command_id, { year: last_year, month: last_month }]));
}
