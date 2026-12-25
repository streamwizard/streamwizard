import { DiscordErrorCode } from "../errors";
import { nullOn } from "../lib/request";
import { route } from "../lib/route";
import { DiscordGuildScopedClient } from "./client";
import type {
  DiscordApplicationCommand,
  DiscordChannel,
  DiscordCreateChannelInput,
  DiscordCreateRoleInput,
  DiscordGuild,
  DiscordMember,
  DiscordMessage,
  DiscordRole,
  DiscordUser,
} from "./types";

/**
 * A server itself, its channels and its roles, over REST with the bot token.
 * It never touches the gateway. A read that hits a rate limit is tried again
 * when the wait is short; otherwise it throws DiscordRateLimitError.
 */
export class DiscordGuildsClient extends DiscordGuildScopedClient {
  /** The guild member with their roles, or null when they're not in the server. */
  async getMember(userId: string): Promise<DiscordMember | null> {
    return this.request<DiscordMember>(route`/guilds/${this.config.guildId}/members/${userId}`).catch(nullOn(DiscordErrorCode.UnknownMember));
  }

  /** Members whose username or nickname starts with `query`. Discord matches prefixes only and returns at most 1000. */
  async searchMembers(query: string, limit = 10): Promise<DiscordMember[]> {
    const params = new URLSearchParams({ query, limit: String(Math.min(Math.max(limit, 1), 1000)) });
    return this.request<DiscordMember[]>(`${route`/guilds/${this.config.guildId}/members/search`}?${params}`);
  }

  /** Any Discord user by id (works for people who left the server), or null. */
  async getUser(userId: string): Promise<DiscordUser | null> {
    return this.request<DiscordUser>(route`/users/${userId}`).catch(nullOn(DiscordErrorCode.UnknownUser));
  }

  /**
   * A channel's messages, oldest first, up to `max` (newest kept). Null when
   * the channel no longer exists.
   */
  async listChannelMessages(channelId: string, max = 1000): Promise<DiscordMessage[] | null> {
    const path = route`/channels/${channelId}/messages`;
    const messages: DiscordMessage[] = [];
    let before: string | undefined;
    try {
      while (messages.length < max) {
        const batch = await this.request<DiscordMessage[]>(`${path}?limit=100${before ? `&before=${before}` : ""}`);
        messages.push(...batch);
        if (batch.length < 100) break;
        before = batch[batch.length - 1]?.id;
      }
    } catch (error) {
      return nullOn(DiscordErrorCode.UnknownChannel)(error);
    }
    return messages.slice(0, max).reverse();
  }

  /** The server, with about how many members it has and how many are online. */
  async getGuild(): Promise<DiscordGuild> {
    return this.request(`${route`/guilds/${this.config.guildId}`}?with_counts=true`);
  }

  /**
   * The server's channels, without threads. Discord leaves out the ones the bot
   * can't see, so a channel that isn't here may still exist: ask
   * getDiscordChannel, which tells a deleted one from a hidden one.
   */
  async listChannels(): Promise<DiscordChannel[]> {
    return this.request(route`/guilds/${this.config.guildId}/channels`);
  }

  /** Makes a channel. Needs Manage Channels, and every permission that the overwrites give or take. */
  async createChannel({ reason, ...channel }: DiscordCreateChannelInput): Promise<DiscordChannel> {
    return this.request(route`/guilds/${this.config.guildId}/channels`, { method: "POST", body: channel, reason });
  }

  /** Includes @everyone (id === guild id) and managed bot roles; callers filter. */
  async listRoles(): Promise<DiscordRole[]> {
    return this.request(route`/guilds/${this.config.guildId}/roles`);
  }

  /**
   * Creates a role. Discord places it at the bottom of the list (just above
   * @everyone), so the bot can always hand it out afterwards. It has no
   * permissions of its own: left out, Discord would copy those of @everyone.
   * Needs Manage Roles.
   */
  async createRole({ reason, ...role }: DiscordCreateRoleInput): Promise<DiscordRole> {
    return this.request(route`/guilds/${this.config.guildId}/roles`, { method: "POST", body: { ...role, permissions: "0" }, reason });
  }

  /** Takes the bot out of the server. A server it isn't in (any more) counts as done. */
  async leave(): Promise<void> {
    await this.request<void>(route`/users/@me/guilds/${this.config.guildId}`, { method: "DELETE" }).catch(
      nullOn(DiscordErrorCode.UnknownGuild),
    );
  }

  /**
   * Commands registered for this guild plus global ones. deploy-commands
   * registers to the guild when DISCORD_GUILD_ID is set and globally
   * otherwise, so reading both covers either setup. Guild entries win on a
   * name clash, matching what members see in Discord.
   */
  async listApplicationCommands(applicationId: string): Promise<DiscordApplicationCommand[]> {
    const [guildCommands, globalCommands] = await Promise.all([
      this.request<DiscordApplicationCommand[]>(route`/applications/${applicationId}/guilds/${this.config.guildId}/commands`),
      this.request<DiscordApplicationCommand[]>(route`/applications/${applicationId}/commands`),
    ]);
    const byName = new Map<string, DiscordApplicationCommand>();
    for (const command of globalCommands) byName.set(command.name, command);
    for (const command of guildCommands) byName.set(command.name, command);
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
}
