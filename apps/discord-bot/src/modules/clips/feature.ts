import type { BotFeature } from "@/modules/servers/feature";

/**
 * Finding a clip of the streamer, for everybody in their server. Our own
 * server belongs to no channel. New clips are posted by rest-api.
 */
export const clipsFeature: BotFeature = {
  name: "clips",
  inOwnServer: false,
  inStreamerServers: "clips",
  commands: ["clip"],
};
