import { supabase } from "@repo/supabase";
import { getDeletedUserIdByTwitchUserId } from "@repo/supabase/queries/users/deleted-user";
import { deleteAccount } from "@/modules/accounts/delete-account";

/**
 * The user disconnected StreamWizard on Twitch. Same clean-up as the
 * delete-account action, minus the Twitch-side steps the user already did.
 * Throws when the data or the sign-in account could not be deleted; safe to
 * run again until it is.
 */
export async function handleUserAuthorizationRevoke(userId: string): Promise<void> {
  await deleteAccount(userId, { reason: "twitch_revoked", revokeTwitch: false });
}

/**
 * The integration row goes with the user's data, before the sign-in account.
 * When only that last step failed, the next delivery finds the user here.
 */
export const findHalfDeletedUserId = (twitchUserId: string): Promise<string | null> =>
  getDeletedUserIdByTwitchUserId(supabase, twitchUserId);
