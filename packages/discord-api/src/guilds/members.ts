import { DiscordErrorCode, DiscordUnavailableError } from "../errors";
import { nullOn } from "../lib/request";
import { route } from "../lib/route";
import { DiscordGuildScopedClient } from "./client";
import type { DiscordMember } from "./types";

/** Discord's longest look back when a ban deletes messages: 7 days. */
const DELETE_MESSAGES_MAX_SECONDS = 604_800;

export class DiscordMembersClient extends DiscordGuildScopedClient {
  /**
   * Bans a user from the guild, member or not, and optionally deletes their
   * messages from the last `deleteMessageSeconds` (max 7 days). Needs Ban
   * Members, and the bot's top role above theirs. `reason` shows in the
   * server's audit log.
   */
  async ban(discordUserId: string, options: { reason?: string; deleteMessageSeconds?: number } = {}): Promise<void> {
    const { reason, deleteMessageSeconds } = options;
    await this.request<void>(route`/guilds/${this.config.guildId}/bans/${discordUserId}`, {
      method: "PUT",
      body: deleteMessageSeconds ? { delete_message_seconds: Math.min(deleteMessageSeconds, DELETE_MESSAGES_MAX_SECONDS) } : {},
      reason,
      failed: "Discord ban failed",
    });
  }

  /** Lifts a ban. A user who isn't banned counts as done. */
  async unban(discordUserId: string, reason?: string): Promise<void> {
    await this.request<void>(route`/guilds/${this.config.guildId}/bans/${discordUserId}`, {
      method: "DELETE",
      reason,
      failed: "Discord unban failed",
    }).catch(nullOn(DiscordErrorCode.UnknownBan, DiscordErrorCode.UnknownUser));
  }

  /** Whether the user is banned from the guild. */
  async isBanned(discordUserId: string): Promise<boolean> {
    const ban = await this.request<object>(route`/guilds/${this.config.guildId}/bans/${discordUserId}`, {
      failed: "Discord ban lookup failed",
    }).catch(nullOn(DiscordErrorCode.UnknownBan, DiscordErrorCode.UnknownUser));
    return ban !== null;
  }

  /**
   * Gives a role; one they already have counts as done. Needs Manage Roles and
   * the bot's top role above this one. Throws DiscordMemberNotFoundError or
   * DiscordRoleNotFoundError when either is gone. `reason` shows in the
   * server's audit log.
   */
  assignRole(discordUserId: string, roleId: string, reason?: string): Promise<void> {
    return this.setRole("PUT", discordUserId, roleId, reason);
  }

  /** Takes a role; one they don't have counts as done. Same rules as assignRole. */
  removeRole(discordUserId: string, roleId: string, reason?: string): Promise<void> {
    return this.setRole("DELETE", discordUserId, roleId, reason);
  }

  private async setRole(method: "PUT" | "DELETE", discordUserId: string, roleId: string, reason?: string): Promise<void> {
    await this.request<void>(route`/guilds/${this.config.guildId}/members/${discordUserId}/roles/${roleId}`, {
      method,
      reason,
      failed: `Discord role ${method} failed`,
    });
  }

  // Fetches the role IDs currently held by a guild member. Returns null if
  // the user isn't a member of the guild, rather than throwing — unlike
  // assignRole/removeRole, "not a member" is the expected outcome of a plain
  // lookup, not an exceptional case callers need to special-case.
  async getRoleIds(discordUserId: string): Promise<string[] | null> {
    const member = await this.request<Pick<DiscordMember, "roles">>(route`/guilds/${this.config.guildId}/members/${discordUserId}`, {
      failed: "Discord member lookup failed",
    }).catch(nullOn(DiscordErrorCode.UnknownMember));
    if (!member) return null;
    if (!Array.isArray(member.roles)) throw new DiscordUnavailableError("Discord member lookup failed: a member without roles", 200);
    return member.roles;
  }

  /**
   * What a member may do in the server as a whole, as Discord works it out from
   * their roles (see hasPermission). A channel can say otherwise:
   * getDiscordChannelMemberPermissions. Throws DiscordMemberNotFoundError when
   * they're not in the server.
   */
  async getPermissions(discordUserId: string): Promise<string> {
    const { permissions } = await this.request<{ permissions: string }>(
      route`/guilds/${this.config.guildId}/permissions/member/${discordUserId}`,
      { failed: "Discord member permission lookup failed" },
    );
    return permissions;
  }
}
