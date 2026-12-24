import { supabase } from "@repo/supabase";
import { getDeletedUserIdByTwitchUserId } from "@repo/supabase/queries/users/deleted-user";
import { recordTwitchDisconnect } from "@repo/supabase/queries/users/twitch-disconnects";
import { isStillDisconnected } from "@/modules/accounts/twitch-disconnected";

/**
 * The user disconnected StreamWizard on Twitch. Deletes nothing: it starts the
 * 7-day wait of modules/accounts/twitch-disconnects.ts, once Twitch itself
 * confirms the login is gone and unless they signed in again since `revokedAt`.
 * Throws when that can't be checked or recorded; safe to run again.
 */
export async function handleUserAuthorizationRevoke(userId: string, revokedAt: Date): Promise<void> {
  if (!(await isStillDisconnected(userId, revokedAt))) {
    console.warn("[eventsub] disconnect for a user who is still connected, skipped", { userId });
    return;
  }
  await recordTwitchDisconnect(supabase, userId, revokedAt);
}

/**
 * The integration row goes with the user's data, before the sign-in account.
 * When a deletion stopped in between, the event finds the user here and the
 * job finishes it.
 */
export const findHalfDeletedUserId = (twitchUserId: string): Promise<string | null> =>
  getDeletedUserIdByTwitchUserId(supabase, twitchUserId);
