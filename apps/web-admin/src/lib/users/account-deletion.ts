import { cmsTags } from "@repo/cms";
import { createServerLeaver } from "@repo/discord-api";
import { destroyInstancesOnNodes } from "@repo/node-token/teardown";
import { configureTracking, trackServer } from "@repo/posthog/server";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { createAccountDeleter, type DeleteAccountResult } from "@repo/supabase/queries/accounts/deletion";
import { accountDeletionRows } from "@repo/supabase/queries/accounts/deletion-rows";
import { markRoleChanges } from "@repo/supabase/queries/discord/servers/role-marks";
import { isAnalyticsOptedOut } from "@repo/supabase/queries/users/analytics-opt-outs";
import { TwitchApi } from "@repo/twitch-api";
import { getAssetsStorage } from "@/lib/assets-storage";
import { revalidateCms } from "@/lib/cms/publish/revalidate";
import { getDiscordContext } from "@/lib/discord/api";
import { removeVerifiedRole } from "@/lib/discord/verified-role";
import { env } from "@/lib/env";
import { revokeWsSockets } from "@/lib/ws-revoke";

configureTracking({
  app: "web-admin",
  onError: (error) => reportError(error, "accounts.delete: posthog"),
  isOptedOut: (userId) => isAnalyticsOptedOut(supabaseAdmin, userId),
});

/**
 * Deletes a user's account in an admin's name. The steps and their order are
 * shared with the user's own "Delete account" and rest-api and live in
 * @repo/supabase/queries/accounts/deletion; this wires web-admin's services.
 * With `banDiscord` they're banned from the Discord server instead of only
 * losing the Verified Member role. Call it only after the admin check.
 */
export function deleteUserAccount(
  userId: string,
  { actorUserId, banDiscord }: { actorUserId: string; banDiscord: boolean },
): Promise<DeleteAccountResult> {
  const deleteAccount = createAccountDeleter({
    ...accountDeletionRows(supabaseAdmin),
    revokeTwitchToken: (twitchUserId) => new TwitchApi(twitchUserId).auth.revokeUserToken(),
    deleteEventSubSubscriptions: (twitchUserId) => new TwitchApi().eventsub.deleteAllSubscriptions(twitchUserId),
    leaveDiscord: async (discordUserId) => {
      const discord = getDiscordContext();
      if (!discord) {
        if (banDiscord) throw new Error("Discord isn't configured for web-admin");
        return;
      }
      if (banDiscord) await discord.api.members.ban(discordUserId, { reason: "StreamWizard account deleted by an admin" });
      else await removeVerifiedRole(supabaseAdmin, discord, discordUserId);
    },
    ownGuildId: env.DISCORD_GUILD_ID,
    leaveDiscordServer: env.DISCORD_BOT_TOKEN
      ? createServerLeaver({
          ownGuildId: env.DISCORD_GUILD_ID,
          botToken: env.DISCORD_BOT_TOKEN,
          markRoles: (change) => markRoleChanges(supabaseAdmin, change),
        })
      : undefined,
    // web-admin's node key signs admin tokens only.
    destroyObsInstances: (instances, ownerId) => destroyInstancesOnNodes(instances, ownerId, { adminUserId: actorUserId }),
    storage: getAssetsStorage(),
    revokeSockets: (id) => revokeWsSockets(id, "all"),
    refreshWorkflowLibrary: async () => {
      await revalidateCms([cmsTags.workflows], "immediate");
    },
    trackDeleted: (id, accountAgeDays) => {
      if (!env.POSTHOG_KEY) throw new Error("POSTHOG_KEY isn't set for web-admin; the email stays on the PostHog person");
      trackServer(id, "account_deleted", { account_age_days: accountAgeDays, reason: "admin" }, { person: { email: null, name: null } });
    },
    report: reportError,
  });
  return deleteAccount(userId, { reason: "admin", revokeTwitch: true, actorUserId });
}
