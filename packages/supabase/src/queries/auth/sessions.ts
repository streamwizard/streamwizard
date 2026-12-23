import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

/** Which of these sign-in sessions still exist (list_live_auth_sessions). Service role only. */
export async function listLiveAuthSessions(client: SupabaseClient<Database>, sessionIds: string[]): Promise<string[]> {
  const { data, error } = await client.rpc("list_live_auth_sessions", { p_session_ids: sessionIds });
  if (error) throw error;
  return data;
}
