import { type DiscordAllowedMentions, whyPingNotAllowed } from "@repo/discord-api";
import { isSnowflake } from "@repo/schemas/ids";
import { readPing } from "@repo/workflows/catalog/discord-fields";
import type { TemplateScope } from "@repo/workflows/variables/resolve";
import { stepText } from "../twitch/text";
import type { StreamerServer } from "./services";

/**
 * Who a message pings. The ping is ours, on a line of its own, and
 * allowed_mentions names exactly that one: an @ in the message itself never
 * reaches anyone (`breakMentions`, message.ts).
 */
type Ping = {
  /** The line above the message, or "". */
  line: string;
  allowed: DiscordAllowedMentions;
  /** Why the ping the streamer picked was left out. */
  leftOut?: string;
};

type Place = { server: StreamerServer; channelId: string; botId: string | null };

const NOBODY: DiscordAllowedMentions = { parse: [] };

/** Why this ping wouldn't work, or null when it does. */
async function whyNoPing(ping: { kind: "everyone" | "here" } | { kind: "role"; roleId: string }, { server, channelId, botId }: Place): Promise<string | null> {
  const wanted = ping.kind === "role" ? ping.roleId : ping.kind;
  switch (await whyPingNotAllowed({ guildId: server.id, channelId, ping: wanted, addedBy: server.addedBy, botId })) {
    case null:
      return null;
    case "role_gone":
      return "that role isn't in your Discord server";
    case "adder_may_not":
      return `the Discord account that added the bot may not ping @${wanted} there itself`;
    case "bot_may_not":
      return "the StreamWizard bot needs Mention Everyone in that channel for it";
  }
}

/** The ping of a message. One that can't work is left out, so the message itself still goes. */
export async function pingFor(setting: string, scope: TemplateScope, place: Place): Promise<Ping> {
  const ping = readPing(setting) ?? { kind: "nobody" };
  if (ping.kind === "nobody") return { line: "", allowed: NOBODY };
  if (ping.kind === "member") {
    const id = stepText(ping.value, scope, false, 50);
    return isSnowflake(id) ? { line: `<@${id}>`, allowed: { parse: [], users: [id] } } : { line: "", allowed: NOBODY, leftOut: "there was no Discord member to ping" };
  }
  const leftOut = await whyNoPing(ping, place);
  if (leftOut) return { line: "", allowed: NOBODY, leftOut };
  return ping.kind === "role" ? { line: `<@&${ping.roleId}>`, allowed: { parse: [], roles: [ping.roleId] } } : { line: `@${ping.kind}`, allowed: { parse: ["everyone"] } };
}
