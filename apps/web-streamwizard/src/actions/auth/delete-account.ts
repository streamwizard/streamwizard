"use server";

import { redirect } from "next/navigation";
import { createServerLeaver } from "@repo/discord-api";
import { destroyInstancesOnNodes } from "@repo/node-token/teardown";
import { reportError } from "@repo/sentry";
import { createAdminClient } from "@repo/supabase/next/admin";
import { createAccountDeleter, SignInAccountLeftError } from "@repo/supabase/queries/accounts/deletion";
import { accountDeletionRows } from "@repo/supabase/queries/accounts/deletion-rows";
import { markRoleChanges } from "@repo/supabase/queries/discord/servers/role-marks";
import { TwitchApi } from "@repo/twitch-api";
import { reportActionError } from "@/lib/action-error";
import { tryUser } from "@/lib/auth";
import { env } from "@/lib/env";
import { getAssetsStorage } from "@/lib/media/assets-storage";
import { revokeWsSockets } from "@/lib/overlays/ws-revoke";
import { track } from "@/lib/tracking/track";
import { removeVerifiedRole } from "@/server/discord/roles";
import { clearLibraryCache } from "@/lib/workflows/library";

// The steps and their order are shared with web-admin and rest-api and live in
// @repo/supabase/queries/accounts/deletion; this file wires this app's services.
export async function deleteAccount() {
  // Not tryAuthContext: a deletion that stopped halfway already took the Twitch
  // link, and running this again finishes it.
  const user = await tryUser();
  if (!user) return { success: false, error: "Unauthorized" };

  const deleteOwnAccount = createAccountDeleter({
    ...accountDeletionRows(createAdminClient()),
    // This can't remove the app from the user's connections on Twitch. They
    // have to do that in Twitch Settings → Connections.
    revokeTwitchToken: (twitchUserId) => new TwitchApi(twitchUserId).auth.revokeUserToken(),
    deleteEventSubSubscriptions: (twitchUserId) => new TwitchApi().eventsub.deleteAllSubscriptions(twitchUserId),
    leaveDiscord: removeVerifiedRole,
    ownGuildId: env.DISCORD_GUILD_ID,
    leaveDiscordServer: createServerLeaver({
      ownGuildId: env.DISCORD_GUILD_ID,
      botToken: env.DISCORD_BOT_TOKEN,
      markRoles: (change) => markRoleChanges(createAdminClient(), change),
    }),
    destroyObsInstances: destroyInstancesOnNodes,
    storage: getAssetsStorage(),
    revokeSockets: (userId) => revokeWsSockets(userId, "all"),
    refreshWorkflowLibrary: async () => clearLibraryCache(),
    // PostHog's existing data is left alone on purpose: the policy allows
    // analytics linked to the account for 12 months after last activity, and
    // rest-api's analytics-retention job removes the person after that.
    // The email is the exception: it comes off the person with this event, so
    // nothing in PostHog can reach a deleted account.
    trackDeleted: (_userId, accountAgeDays) =>
      track("account_deleted", { account_age_days: accountAgeDays }, user, { profile: "forget" }),
    report: reportError,
  });

  try {
    await deleteOwnAccount(user.id, { reason: "requested", revokeTwitch: true });
  } catch (error) {
    reportActionError(error, "actions/delete-account");
    return {
      success: false,
      error:
        error instanceof SignInAccountLeftError
          ? "Couldn't finish deleting your account. Try again, or contact us if it keeps failing."
          : "Couldn't delete your account. Try again, or contact us if it keeps failing.",
    };
  }
  redirect("/goodbye");
}
