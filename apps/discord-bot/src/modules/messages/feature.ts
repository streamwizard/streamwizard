import { messageRoutes } from "@/modules/messages/routes";
import type { BotFeature } from "@/modules/servers/feature";

/** The messages a streamer designs. StreamWizard's own server has its own routes (http/routes/built-messages.ts). */
export const messagesFeature: BotFeature = {
  name: "messages",
  inOwnServer: false,
  inStreamerServers: "always",
  serverRoutes: messageRoutes,
};
