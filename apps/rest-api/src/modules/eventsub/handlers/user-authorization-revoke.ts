import { supabase } from "@repo/supabase";
import { getTwitchIntegrationByBroadcasterId } from "@repo/supabase/queries/users/user";
import type { UserAuthorizationRevokeEvent } from "@repo/schemas/eventsub/user";
import { deleteAccount } from "@/modules/accounts/delete-account";

// The user disconnected StreamWizard on Twitch. Same clean-up as the
// delete-account action, minus the Twitch-side steps the user already did.
export const handleUserAuthorizationRevoke = async (event: UserAuthorizationRevokeEvent) => {
  const { data: integration, error } = await getTwitchIntegrationByBroadcasterId(supabase, event.user_id);
  // PGRST116 (no row): already deleted or never registered.
  if (error && error.code !== "PGRST116") throw error;
  if (!integration) return;

  await deleteAccount(integration.user_id, { reason: "twitch_revoked", revokeTwitch: false });
};
