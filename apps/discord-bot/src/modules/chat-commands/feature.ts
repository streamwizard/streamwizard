import type { BotFeature } from "@/modules/servers/feature";
import { forgetCommands } from "./lookup";

/** The commands a streamer made for Twitch chat and Discord. modules/commands puts them in Discord, modules/interactions runs them. */
export const chatCommandsFeature: BotFeature = {
  name: "chat commands",
  inOwnServer: false,
  inStreamerServers: "always",
  forget: forgetCommands,
};
