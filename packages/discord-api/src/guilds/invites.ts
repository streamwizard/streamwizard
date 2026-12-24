import { DiscordErrorCode, DiscordForbiddenError, DiscordUnavailableError } from "../errors";
import { route } from "../lib/route";
import { DiscordGuildScopedClient } from "./client";
import type { DiscordInvite } from "./types";

/** Which links people can join a server with, and how often each was used. Needs Manage Server. */
export class DiscordInvitesClient extends DiscordGuildScopedClient {
  /**
   * Every link that still works, the server's own address (getVanity) not
   * included. Without Manage Server but with View Audit Log Discord sends the
   * links without their counts. That throws DiscordForbiddenError here, so
   * nobody reads a missing count as a zero.
   */
  async list(): Promise<DiscordInvite[]> {
    const invites = await this.request<DiscordInvite[]>(route`/guilds/${this.config.guildId}/invites`);
    if (invites.some((invite) => typeof invite.uses !== "number")) {
      throw new DiscordForbiddenError(
        "Discord sent the invites without their counts: the bot needs Manage Server",
        DiscordErrorCode.MissingPermissions,
      );
    }
    return invites;
  }

  /** The server's own address (discord.gg/<code>) and how many people used it, or null when it has none. */
  async getVanity(): Promise<{ code: string; uses: number } | null> {
    const { code, uses } = await this.request<{ code: string | null; uses: number }>(route`/guilds/${this.config.guildId}/vanity-url`);
    // Discord says null when there is none.
    if (code === undefined) throw new DiscordUnavailableError("Discord vanity address lookup failed: an answer without a code", 200);
    return code ? { code, uses } : null;
  }
}
