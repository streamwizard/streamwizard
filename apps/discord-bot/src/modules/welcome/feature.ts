import type { Guild } from "discord.js";
import { SERVER_ROUTES } from "@repo/discord-bot-client/contract";
import type { DiscordServerFeature } from "@repo/supabase/queries/discord/servers/settings";
import { serverRoute } from "@/http/server-route";
import { getServerAccess, mayStart } from "@/modules/servers/access";
import type { BotFeature } from "@/modules/servers/feature";
import { AGREE_BUTTON_ID, handleAgree } from "./agree";
import { checkWelcome } from "./arrivals";
import { checkJoinRole, type JoinRoleSettings } from "./join-role";
import { boostPost, checkPost, leavePost, type BoostSettings, type LeaveSettings, type WelcomeSettings } from "./member-post";
import { forgetKnownProblems } from "./problems";
import { testBoost, testLeave, testWelcome } from "./test-welcome";

/** Nothing happens to the members who are there already, so all there is to do is say what would go wrong. */
const checkWhenOn =
  (
    feature: DiscordServerFeature,
    check: (guild: Guild, settings: WelcomeSettings & JoinRoleSettings & LeaveSettings & BoostSettings) => Promise<void>,
  ) =>
  async (guild: Guild): Promise<void> => {
    const access = await getServerAccess(guild.id);
    if (access.kind === "active" && mayStart(access, feature)) await check(guild, access.server.settings);
  };

// New members come in through src/events/welcome/guildMemberAdd.ts and
// guildMemberUpdate.ts, which call new-members.ts. Who leaves comes in through
// guildMemberRemove.ts and guildBanAdd.ts there, which call departures.ts, and
// a boost through boosts.ts.

export const welcomeFeature: BotFeature = {
  name: "welcome",
  inOwnServer: false,
  inStreamerServers: "welcome",
  serverRoutes: [
    serverRoute(SERVER_ROUTES.testWelcome, async ({ guild, access }) => ({
      ok: true as const,
      ...(await testWelcome(guild, access.server.server.added_by_discord_user_id)),
    })),
  ],
  forget: forgetKnownProblems,
  update: checkWhenOn("welcome", checkWelcome),
};

export const leaveFeature: BotFeature = {
  name: "leave message",
  inOwnServer: false,
  inStreamerServers: "leave",
  serverRoutes: [
    serverRoute(SERVER_ROUTES.testLeave, async ({ guild, access }) => ({
      ok: true as const,
      ...(await testLeave(guild, access.server.server.added_by_discord_user_id)),
    })),
  ],
  update: checkWhenOn("leave", (guild, settings) => checkPost(guild, leavePost(settings))),
};

export const boostFeature: BotFeature = {
  name: "boost message",
  inOwnServer: false,
  inStreamerServers: "boost",
  serverRoutes: [
    serverRoute(SERVER_ROUTES.testBoost, async ({ guild, access }) => ({
      ok: true as const,
      ...(await testBoost(guild, access.server.server.added_by_discord_user_id)),
    })),
  ],
  update: checkWhenOn("boost", (guild, settings) => checkPost(guild, boostPost(settings))),
};

export const joinRoleFeature: BotFeature = {
  name: "join role",
  inOwnServer: false,
  inStreamerServers: "join_role",
  update: checkWhenOn("join_role", checkJoinRole),
};

/** The button under the rules. It answers also while the role is off, because it is still in Discord then. */
export const agreeFeature: BotFeature = {
  name: "agree to the rules",
  inOwnServer: false,
  inStreamerServers: "always",
  components: [
    {
      matches: (customId) => customId === AGREE_BUTTON_ID,
      async button(interaction) {
        const access = interaction.guildId ? await getServerAccess(interaction.guildId) : null;
        if (access?.kind === "active") await handleAgree(interaction, access.server.settings);
      },
    },
  ],
};
