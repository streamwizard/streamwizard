import type { BotFeature } from "@/modules/servers/feature";
import { markCommandsDirty } from "./schedule";

/** Keeps the slash commands of each server in line with what is on there. Our own server has it too, from modules/commands/sync.ts. */
export const commandsFeature: BotFeature = {
  name: "commands",
  inOwnServer: true,
  inStreamerServers: "always",
  // Also after a plan ended: the commands go away then, all but /privacy.
  update: async (guild) => markCommandsDirty(guild.id),
};
