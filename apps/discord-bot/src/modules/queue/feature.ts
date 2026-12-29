import { SERVER_ROUTES } from "@repo/discord-bot-client/contract";
import { placeRoute } from "@/modules/messages/placed-message";
import type { BotFeature } from "@/modules/servers/feature";
import { placeQueueCard, QUEUE_IDS } from "./card";
import { pressQueue } from "./use";

/** The viewer queue in Discord. /join and /leave are commands of the streamer (modules/chat-commands). */
export const queueFeature: BotFeature = {
  name: "viewer queue",
  inOwnServer: false,
  inStreamerServers: "always",
  components: [
    { matches: (id) => id === QUEUE_IDS.join || id === QUEUE_IDS.leave, button: pressQueue },
    { matches: (id) => id === QUEUE_IDS.form, form: pressQueue },
  ],
  serverRoutes: [placeRoute(SERVER_ROUTES.queueCard, placeQueueCard)],
};
