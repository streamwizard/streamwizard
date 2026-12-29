import { SERVER_ROUTES } from "@repo/discord-bot-client/contract";
import { placeRoute } from "@/modules/messages/placed-message";
import type { BotFeature } from "@/modules/servers/feature";
import { placeLinkPanel } from "./link-panel";

/** The message with the button that connects somebody's Twitch account. Without a switch: it is there or it isn't. */
export const viewerLinkFeature: BotFeature = {
  name: "viewer link",
  inOwnServer: false,
  inStreamerServers: "always",
  serverRoutes: [placeRoute(SERVER_ROUTES.linkPanel, placeLinkPanel)],
};
