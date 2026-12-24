import { SERVER_ROUTES } from "@repo/discord-bot-client/contract";
import { anyStateRoute, BotRefusalError, NOT_IN_SERVER } from "@/http/server-route";
import { getServerAccess } from "@/modules/servers/access";
import type { BotFeature } from "@/modules/servers/feature";
import { placeLinkPanel } from "./link-panel";

const PAUSED = "The bot is paused in this server, so it can't post this now. Open the server's page to see why.";

/** The message with the button that connects somebody's Twitch account. Without a switch: it is there or it isn't. */
export const viewerLinkFeature: BotFeature = {
  name: "viewer link",
  inOwnServer: false,
  inStreamerServers: "always",
  serverRoutes: [
    // Taking the message away also works in a server where nothing new may start.
    anyStateRoute(SERVER_ROUTES.linkPanel, async ({ client, guildId, body: { channelId } }) => {
      const guild = client.guilds.cache.get(guildId);
      if (!guild) throw new BotRefusalError("not_in_server", NOT_IN_SERVER);
      if (channelId && (await getServerAccess(guildId)).kind !== "active") throw new BotRefusalError("ended", PAUSED);
      return { ok: true as const, ...(await placeLinkPanel(guild, channelId)) };
    }),
  ],
};
