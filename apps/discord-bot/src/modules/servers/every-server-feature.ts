import { invalidateGuildPermissionCache } from "@/lib/permissions";
import type { BotFeature } from "./feature";

/** Commands every server the bot works in has, whatever is switched on there. */
export const everyServerFeature: BotFeature = {
  name: "every server",
  inOwnServer: true,
  inStreamerServers: "always",
  commands: ["clear", "permissions", "ping"],
  forget: invalidateGuildPermissionCache,
};
