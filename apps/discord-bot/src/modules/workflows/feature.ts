import { client } from "@/lib/discord-client";
import type { BotFeature } from "@/modules/servers/feature";
import { isWorkflowButton, pressWorkflowButton } from "./buttons";
import { workflowsChanged } from "./jobs";
import { stopWatching, watchRoles } from "./role-watch";

/** Lets what happens in a streamer's server start their workflows. The commands are in modules/commands and modules/interactions. */
export const workflowsFeature: BotFeature = {
  name: "workflows",
  inOwnServer: false,
  inStreamerServers: "always",
  components: [{ matches: isWorkflowButton, button: pressWorkflowButton }],
  forget(guildId) {
    if (!client.guilds.cache.has(guildId)) stopWatching(guildId);
    workflowsChanged();
  },
  // Also after a plan ended: the bot stops watching the roles there.
  update: watchRoles,
};
