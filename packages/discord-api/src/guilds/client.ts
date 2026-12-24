import { discordRequest, type DiscordRequest } from "../lib/request";

export interface DiscordApiConfig {
  guildId: string;
  /** DISCORD_BOT_TOKEN when left out. */
  botToken?: string;
}

/** Calls about one server with one bot token. */
export abstract class DiscordGuildScopedClient {
  constructor(protected readonly config: DiscordApiConfig) {}

  protected request<T>(path: string, request: Omit<DiscordRequest, "token"> = {}): Promise<T> {
    return discordRequest<T>(path, { ...request, token: this.config.botToken });
  }
}
