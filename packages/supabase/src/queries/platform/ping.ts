import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

/** Asks the database for one small answer. Throws when none comes. Needs a service-role client. */
export async function pingDatabase(client: SupabaseClient<Database>, signal: AbortSignal): Promise<void> {
  const { error } = await client.from("user_roles").select("id").limit(1).abortSignal(signal);
  if (error) throw error;
}
