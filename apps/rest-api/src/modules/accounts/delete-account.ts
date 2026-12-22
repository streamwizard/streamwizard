import { cmsTags } from "@repo/cms";
import { DiscordApi } from "@repo/discord-api";
import { trackServer } from "@repo/posthog/server";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { queueCmsRevalidation } from "@repo/supabase/queries/cms/schedule";
import { getDiscordUserIdForUser, getGuildSettings } from "@repo/supabase/queries/discord/discord";
import { getPlatformEventIdentity, logPlatformEvent, toPlatformEventIdentity } from "@repo/supabase/queries/platform/events";
import { deleteTicketAttachments } from "@repo/supabase/queries/tickets/tickets";
import { countActiveObsInstances } from "@repo/supabase/queries/users/admin-users";
import { deleteUserData, getTwitchLinkByUserId } from "@repo/supabase/queries/users/user";
import { TwitchApi } from "@repo/twitch-api";
import { r2 } from "@/lib/r2";
import { revokeAllUserSockets } from "@/lib/ws-server";
import { createAccountDeleter } from "@/modules/accounts/account-deleter";
import { destroyUserCloudObsInstances } from "@/modules/accounts/cloud-obs-teardown";
import { liveEnv } from "@/modules/discord-live/target";

export type { DeleteAccountOptions, DeleteAccountReason, DeleteAccountStatus } from "@/modules/accounts/account-deleter";

// The account deletion rest-api runs on its own: when the user disconnects
// StreamWizard on Twitch (user.authorization.revoke) and when an account has
// been inactive for 24 months (jobs/inactive-accounts.ts). Same clean-up as
// web-streamwizard's delete-account action. The steps and their order live in
// account-deleter.ts; this file wires them to the real services.

const storage = r2;

export const deleteAccount = createAccountDeleter({
  getAuthUser: async (userId) => {
    const { data, error } = await supabase.auth.admin.getUserById(userId);
    if (error && error.status !== 404) throw error;
    return data?.user ? { createdAt: data.user.created_at } : null;
  },
  countActiveObsInstances: (userId) => countActiveObsInstances(supabase, userId),
  getTwitchUserId: async (userId) => (await getTwitchLinkByUserId(supabase, userId))?.twitch_user_id ?? null,
  getDiscordUserId: (userId) => getDiscordUserIdForUser(supabase, userId),
  revokeTwitchToken: (twitchUserId) => new TwitchApi(twitchUserId).auth.revokeUserToken(),
  deleteEventSubSubscriptions: async (twitchUserId) => {
    const eventsub = new TwitchApi().eventsub;
    const { data } = await eventsub.getSubscriptions(twitchUserId);
    await Promise.all(data.map((sub) => eventsub.deleteSubscription(sub.id, twitchUserId)));
  },
  removeVerifiedRole: async (discordUserId) => {
    const discord = liveEnv();
    if (!discord) return;
    const settings = await getGuildSettings(supabase, discord.guildId);
    if (!settings?.verified_role_id) return;
    await new DiscordApi({ botToken: discord.botToken, guildId: discord.guildId }).members.removeRole(
      discordUserId,
      settings.verified_role_id,
    );
  },
  destroyCloudObsInstances: destroyUserCloudObsInstances,
  files: storage
    ? {
        deleteTicketAttachments: (discordUserId) =>
          deleteTicketAttachments(supabase, discordUserId, (key) => storage.deleteObject(key)),
        deleteMedia: async (userId) => {
          await storage.deletePrefix(`assets/${userId}/`);
        },
      }
    : null,
  deleteUserData: async (twitchUserId, reason) => {
    const { error } = await deleteUserData(supabase, twitchUserId, reason);
    if (error) throw error;
  },
  logDeleted: async (userId, reason) => {
    let identity = toPlatformEventIdentity(null);
    try {
      identity = await getPlatformEventIdentity(supabase, userId);
    } catch (error) {
      reportError(error, "accounts.delete: identity", { userId });
    }
    await logPlatformEvent(
      supabase,
      { type: "user.deleted", subjectUserId: userId, payload: { ...identity, reason } },
      "accounts.delete: platform event",
    );
  },
  deleteAuthUser: async (userId) => {
    const { error } = await supabase.auth.admin.deleteUser(userId);
    if (error) throw error;
  },
  // The CMS scheduler passes it on to the site within a minute.
  refreshWorkflowLibrary: async () => {
    const { error } = await queueCmsRevalidation(supabase, { tags: [cmsTags.workflows], mode: "immediate" });
    if (error) throw error;
  },
  revokeSockets: revokeAllUserSockets,
  trackDeleted: (userId, props) => trackServer(userId, "account_deleted", props, { person: { email: null, name: null } }),
  report: reportError,
});
