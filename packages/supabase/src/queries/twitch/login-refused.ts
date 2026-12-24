import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

/**
 * Remembers that Twitch refused this channel's stored login for good. Only
 * while the row still holds the refresh token that was refused (null: it has
 * none), so a sign-in that came in between isn't marked. Storing another
 * refresh token clears it again (a trigger on the table).
 */
export async function markTwitchLoginRefused(
  client: DBClient,
  channelId: string,
  refusedRefreshTokenCiphertext: string | null,
): Promise<void> {
  const update = client
    .from("integrations_twitch")
    .update({ login_refused_at: new Date().toISOString() })
    .eq("twitch_user_id", channelId)
    .is("login_refused_at", null);
  const { error } = await (refusedRefreshTokenCiphertext === null
    ? update.is("refresh_token_ciphertext", null)
    : update.eq("refresh_token_ciphertext", refusedRefreshTokenCiphertext));
  if (error) throw error;
}

/** Whether the signed-in user has to connect Twitch again (RLS picks the row). */
export async function isTwitchLoginRefused(client: DBClient): Promise<boolean> {
  const { data, error } = await client.from("integrations_twitch").select("login_refused_at").maybeSingle();
  if (error) throw error;
  return Boolean(data?.login_refused_at);
}
