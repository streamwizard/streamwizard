import { supabase } from "@repo/supabase";
import { hasSignedInSince } from "@repo/supabase/queries/users/signed-in-since";
import { getTwitchUserIdByUserId } from "@repo/supabase/queries/users/user";
import { TwitchApi } from "@repo/twitch-api";

/**
 * Whether the user is still gone: no sign-in since `disconnectedAt`, and Twitch
 * itself refuses their login. Without a Twitch link there is nothing left to
 * ask about, because an earlier deletion already cleared the data. Throws when
 * either can't be checked.
 */
export async function isStillDisconnected(userId: string, disconnectedAt: Date): Promise<boolean> {
  if (await hasSignedInSince(supabase, userId, disconnectedAt)) return false;
  const twitchUserId = await getTwitchUserIdByUserId(supabase, userId);
  return twitchUserId === null || new TwitchApi(twitchUserId).auth.isUserAccessGone();
}
