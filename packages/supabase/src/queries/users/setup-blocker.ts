import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

/**
 * The "what's kept you from getting an overlay on stream?" card on the setup
 * checklist (`setup_blocker_responses`, one row per account). Called as the
 * signed-in user: RLS limits every read and write to their own row.
 *
 * No upsert: PostgREST's upsert would also SET user_id, which the table
 * doesn't let users update. Update first, insert when there was no row.
 */

type Client = SupabaseClient<Database>;
type Row = Database["public"]["Tables"]["setup_blocker_responses"]["Row"];

export type SetupBlockerResponse = Pick<Row, "answered_at" | "dismiss_count" | "last_dismissed_at">;

export async function getSetupBlockerResponse(client: Client, userId: string): Promise<SetupBlockerResponse | null> {
  const { data, error } = await client
    .from("setup_blocker_responses")
    .select("answered_at, dismiss_count, last_dismissed_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

type Changes = Pick<
  Database["public"]["Tables"]["setup_blocker_responses"]["Update"],
  "answer" | "details" | "answered_at" | "dismiss_count" | "last_dismissed_at"
>;

async function writeRow(client: Client, userId: string, changes: Changes): Promise<void> {
  const { data, error } = await client
    .from("setup_blocker_responses")
    .update(changes)
    .eq("user_id", userId)
    .select("user_id");
  if (error) throw error;
  if (data.length > 0) return;
  const { error: insertError } = await client.from("setup_blocker_responses").insert({ user_id: userId, ...changes });
  if (!insertError) return;
  // Another write (an answer and a "not now" at once) made the row first.
  if (insertError.code !== "23505") throw insertError;
  const { error: retryError } = await client.from("setup_blocker_responses").update(changes).eq("user_id", userId);
  if (retryError) throw retryError;
}

export async function saveSetupBlockerAnswer(
  client: Client,
  userId: string,
  answer: string,
  details: string | null,
): Promise<void> {
  await writeRow(client, userId, { answer, details, answered_at: new Date().toISOString() });
}

/** Records one more "not now" and returns how many there have been. */
export async function recordSetupBlockerDismissal(client: Client, userId: string): Promise<number> {
  const current = await getSetupBlockerResponse(client, userId);
  const dismissCount = (current?.dismiss_count ?? 0) + 1;
  await writeRow(client, userId, { dismiss_count: dismissCount, last_dismissed_at: new Date().toISOString() });
  return dismissCount;
}
