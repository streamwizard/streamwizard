import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { getTwitchIntegrationByBroadcasterId, deleteUserData } from "@repo/supabase/queries/users/user";
import type { UserAuthorizationRevokeEvent } from "@repo/schemas/eventsub/user";
import { deleteAuthUser, purgeUserFiles } from "@/modules/account/delete";

// The user disconnected StreamWizard on Twitch. Same clean-up as the
// delete-account action, minus the Twitch-side steps the user already did.

/** The user's R2 files, before delete_user_data drops the rows that name them. Best-effort. */
async function purgeR2Files(twitchUserId: string): Promise<void> {
  let userId: string;
  try {
    const { data: integration } = await getTwitchIntegrationByBroadcasterId(supabase, twitchUserId);
    if (!integration) return;
    userId = integration.user_id;
  } catch (error) {
    reportError(error, "eventsub.revoke: r2 files", { twitchUserId });
    return;
  }
  await purgeUserFiles(userId, "eventsub.revoke");
}

export const handleUserAuthorizationRevoke = async (event: UserAuthorizationRevokeEvent) => {
  await purgeR2Files(event.user_id);

  const { data: userId, error } = await deleteUserData(supabase, event.user_id, "twitch_revoked");

  if (error) throw error;

  // User not found — already deleted or never registered
  if (!userId) return;

  await deleteAuthUser(userId);
};
