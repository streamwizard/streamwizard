import { Events, PermissionFlagsBits, type Role } from "discord.js";
import { inviteTracker } from "@/modules/invites/live-tracker";
import type { BotEvent } from "@/types/discord";

const NEEDED = [PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageChannels];
const changed = (before: Role, after: Role) => NEEDED.some((permission) => before.permissions.has(permission) !== after.permissions.has(permission));

// The bot got or lost a permission the invite tracker needs: count again, or
// say on the dashboard what is missing.
export default {
  name: Events.GuildRoleUpdate,
  async execute(oldRole, newRole) {
    const { guild } = newRole;
    if (!inviteTracker.follows(guild.id) || !changed(oldRole, newRole)) return;
    if (guild.members.me?.roles.cache.has(newRole.id)) await inviteTracker.refresh(guild.id);
  },
} satisfies BotEvent<typeof Events.GuildRoleUpdate>;
