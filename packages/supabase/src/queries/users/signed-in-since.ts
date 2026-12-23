import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

/**
 * Whether the user signed in, or connected Twitch, after `since`. Reads the
 * auth user's own sign-in time, that of each linked identity (set as soon as
 * Twitch confirms the user) and when the Twitch row was made. The row's
 * updated_at doesn't count: a token refresh moves it too. False for a user who
 * is gone. Throws on a failed read. Service-role client only.
 */
export async function hasSignedInSince(client: SupabaseClient<Database>, userId: string, since: Date): Promise<boolean> {
  const [auth, integration] = await Promise.all([
    client.auth.admin.getUserById(userId),
    client.from("integrations_twitch").select("created_at").eq("user_id", userId).maybeSingle(),
  ]);
  if (auth.error && auth.error.status !== 404) throw auth.error;
  if (integration.error) throw integration.error;

  const user = auth.data.user;
  const times = [
    user?.last_sign_in_at,
    ...(user?.identities ?? []).map((identity) => identity.last_sign_in_at),
    integration.data?.created_at,
  ];
  return times.some((time) => !!time && Date.parse(time) > since.getTime());
}
