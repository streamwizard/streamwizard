import { REST, type Client, type RESTOptions } from "discord.js";

/**
 * A REST client of its own, set up like the bot's, that gives up on the rate
 * limits `rejectOnRateLimit` picks. The bot's own client waits every one out,
 * and with it everything else that goes to the same place.
 */
export function impatientRest(client: Client, rejectOnRateLimit: RESTOptions["rejectOnRateLimit"]): REST {
  if (!client.token) throw new Error("Bot token missing for a REST client");
  return new REST({ ...client.rest.options, rejectOnRateLimit }).setToken(client.token);
}
