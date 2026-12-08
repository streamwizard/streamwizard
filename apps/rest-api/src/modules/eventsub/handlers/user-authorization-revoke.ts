import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { getTwitchIntegrationByBroadcasterId, deleteUserData } from "@repo/supabase/queries/users/user";
import type { UserAuthorizationRevokeEvent } from "@repo/schemas/eventsub/user";
import {
  collectTicketAttachmentKeys,
  deleteAuthUser,
  purgeUserFiles,
  revokeVerifiedRole,
} from "@/modules/account/delete";

// The user disconnected StreamWizard on Twitch. Same clean-up as the
// delete-account route, minus the Twitch-side steps the user already did.

/** Our user id for the Twitch user, or null when unknown or the read failed (reported). */
async function findUserId(twitchUserId: string): Promise<string | null> {
  try {
    const { data: integration } = await getTwitchIntegrationByBroadcasterId(supabase, twitchUserId);
    return integration?.user_id ?? null;
  } catch (error) {
    reportError(error, "eventsub.revoke: user lookup", { twitchUserId });
    return null;
  }
}

export const handleUserAuthorizationRevoke = async (event: UserAuthorizationRevokeEvent) => {
  const knownUserId = await findUserId(event.user_id);
  let attachmentKeys: string[] = [];
  if (knownUserId) {
    await revokeVerifiedRole(knownUserId, "eventsub.revoke");
    attachmentKeys = await collectTicketAttachmentKeys(knownUserId, "eventsub.revoke");
  }

  const { data: userId, error } = await deleteUserData(supabase, event.user_id, "twitch_revoked");

  if (error) throw error;

  // User not found — already deleted or never registered
  if (!userId) return;

  // Not awaited, like the route; it reports its own failures. The hourly
  // asset reconciler removes media left behind.
  void purgeUserFiles(userId, attachmentKeys, "eventsub.revoke");

  await deleteAuthUser(userId);
};
