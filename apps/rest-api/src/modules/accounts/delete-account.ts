import { cmsTags } from "@repo/cms";
import { createServerLeaver, DiscordApi } from "@repo/discord-api";
import { destroyInstancesOnNodes } from "@repo/node-token/teardown";
import { trackServer } from "@repo/posthog/server";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import {
  type AccountDeletionServices,
  createAccountDeleter,
  type DeleteAccountOptions,
  type DeleteAccountResult,
} from "@repo/supabase/queries/accounts/deletion";
import { accountDeletionRows } from "@repo/supabase/queries/accounts/deletion-rows";
import { queueCmsRevalidation } from "@repo/supabase/queries/cms/schedule";
import { getGuildSettings } from "@repo/supabase/queries/discord/discord";
import { markRoleChanges } from "@repo/supabase/queries/discord/servers/role-marks";
import { TwitchApi } from "@repo/twitch-api";
import { env } from "@/env";
import { r2 } from "@/lib/r2";
import { revokeAllUserSockets } from "@/lib/ws-server";
import { liveEnv } from "@/modules/discord-live/target";

// The account deletion of rest-api: when the user asks for it in the phone app
// (routes.ts), and on its own 7 days after the user disconnected StreamWizard on
// Twitch (twitch-disconnects.ts), when an account has been inactive for 24
// months (jobs/inactive-accounts.ts) and 90 days after a permanent ban
// (jobs/banned-accounts.ts). The steps and their order are
// shared with web-streamwizard and web-admin and live in
// @repo/supabase/queries/accounts/deletion; this file wires rest-api's services.

const services: Omit<AccountDeletionServices, "ownGuildId" | "leaveDiscordServer"> = {
  revokeTwitchToken: (twitchUserId) => new TwitchApi(twitchUserId).auth.revokeUserToken(),
  deleteEventSubSubscriptions: (twitchUserId) => new TwitchApi().eventsub.deleteAllSubscriptions(twitchUserId),
  leaveDiscord: async (discordUserId) => {
    const discord = liveEnv();
    if (!discord) return;
    const settings = await getGuildSettings(supabase, discord.guildId);
    if (!settings?.verified_role_id) return;
    await new DiscordApi({ botToken: discord.botToken, guildId: discord.guildId }).members.removeRole(
      discordUserId,
      settings.verified_role_id,
    );
  },
  destroyObsInstances: destroyInstancesOnNodes,
  storage: r2,
  // The CMS scheduler passes it on to the site within a minute.
  refreshWorkflowLibrary: async () => {
    const { error } = await queueCmsRevalidation(supabase, { tags: [cmsTags.workflows], mode: "immediate" });
    if (error) throw error;
  },
  revokeSockets: revokeAllUserSockets,
  trackDeleted: (userId, accountAgeDays, reason) =>
    trackServer(
      userId,
      "account_deleted",
      { account_age_days: accountAgeDays, reason: reason === "requested" ? undefined : reason },
      { person: { email: null, name: null } },
    ),
  report: reportError,
};

export function deleteAccount(userId: string, options: DeleteAccountOptions): Promise<DeleteAccountResult> {
  const ownGuildId = env.DISCORD_GUILD_ID;
  // A leaver for each account: it has 20 seconds for the roles in all its servers together.
  const leaveDiscordServer = env.DISCORD_BOT_TOKEN
    ? createServerLeaver({
        ownGuildId,
        botToken: env.DISCORD_BOT_TOKEN,
        markRoles: (change) => markRoleChanges(supabase, change),
      })
    : undefined;
  return createAccountDeleter({ ...accountDeletionRows(supabase), ...services, ownGuildId, leaveDiscordServer })(userId, options);
}
