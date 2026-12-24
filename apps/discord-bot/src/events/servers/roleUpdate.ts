import { Events, PermissionFlagsBits, type Role } from "discord.js";
import { checkManagerAfterServerChange } from "@/modules/servers/lifecycle/manager-check";
import type { BotEvent } from "@/types/discord";

const manages = (role: Role) => role.permissions.has(PermissionFlagsBits.ManageGuild);

// A role began or stopped to manage the server. It may be the role of whoever added the bot.
export default {
  name: Events.GuildRoleUpdate,
  async execute(oldRole, newRole) {
    if (manages(oldRole) !== manages(newRole)) await checkManagerAfterServerChange(newRole.guild);
  },
} satisfies BotEvent<typeof Events.GuildRoleUpdate>;
