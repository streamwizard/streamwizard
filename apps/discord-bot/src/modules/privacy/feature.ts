import type { BotFeature } from "@/modules/servers/feature";
import { privacyButtons } from "./answers";

/**
 * /privacy: what we keep about somebody in a server, for that member. Every
 * server has it, whatever is switched on there, and also after its plan ended:
 * what was saved is still there for a while then.
 */
export const privacyFeature: BotFeature = {
  name: "privacy",
  inOwnServer: true,
  inStreamerServers: "always",
  alsoWhenEnded: true,
  commands: ["privacy"],
  components: [{ matches: (customId) => customId.startsWith("privacy:"), button: privacyButtons }],
};
