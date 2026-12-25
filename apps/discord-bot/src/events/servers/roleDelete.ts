import { Events, PermissionFlagsBits } from "discord.js";
import { checkManagerAfterServerChange } from "@/modules/servers/lifecycle/manager-check";
import type { BotEvent } from "@/types/discord";

// A role that managed the server is gone. It may be the role of whoever added the bot.
export default {
  name: Events.GuildRoleDelete,
  async execute(role) {
    if (role.permissions.has(PermissionFlagsBits.ManageGuild)) await checkManagerAfterServerChange(role.guild);
  },
} satisfies BotEvent<typeof Events.GuildRoleDelete>;
