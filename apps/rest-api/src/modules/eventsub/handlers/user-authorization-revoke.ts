import { supabase } from "@repo/supabase";
import { getDeletedUserIdByTwitchUserId } from "@repo/supabase/queries/users/deleted-user";
import { hasSignedInSince } from "@repo/supabase/queries/users/signed-in-since";
import { deleteAccount } from "@/modules/accounts/delete-account";

/**
 * The user disconnected StreamWizard on Twitch. Same clean-up as the
 * delete-account action, minus the Twitch-side steps the user already did.
 * An account the user signed in to after `revokedAt` is kept. Throws when that
 * can't be checked, or when the data or the sign-in account could not be
 * deleted; safe to run again until it is.
 */
export async function handleUserAuthorizationRevoke(userId: string, revokedAt: Date): Promise<void> {
  await deleteAccount(userId, {
    reason: "twitch_revoked",
    revokeTwitch: false,
    stillDue: async () => !(await hasSignedInSince(supabase, userId, revokedAt)),
  });
}

/**
 * The integration row goes with the user's data, before the sign-in account.
 * When only that last step failed, the next delivery finds the user here.
 */
export const findHalfDeletedUserId = (twitchUserId: string): Promise<string | null> =>
  getDeletedUserIdByTwitchUserId(supabase, twitchUserId);
