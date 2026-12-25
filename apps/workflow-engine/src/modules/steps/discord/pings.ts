import { DiscordApi, type DiscordAllowedMentions, DiscordMemberNotFoundError, getDiscordChannelMemberPermissions } from "@repo/discord-api";
import { DiscordPermission, hasPermission } from "@repo/discord-api/permissions";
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

/** Whether whoever added the bot may ping everyone in that channel themselves. The server's owner always may. */
async function addedByMayPingEveryone({ server, channelId }: Place): Promise<boolean> {
  if (!server.addedBy) return false;
  try {
    if (hasPermission(await getDiscordChannelMemberPermissions(channelId, server.addedBy), DiscordPermission.MentionEveryone)) return true;
  } catch (error) {
    if (error instanceof DiscordMemberNotFoundError) return false;
    throw error;
  }
  return (await new DiscordApi({ guildId: server.id }).guilds.getGuild()).owner_id === server.addedBy;
}

async function botMayPing({ channelId, botId }: Place): Promise<boolean> {
  // Without its id there's nobody to ask about. Discord then decides by itself.
  if (!botId) return true;
  return hasPermission(await getDiscordChannelMemberPermissions(channelId, botId), DiscordPermission.MentionEveryone);
}

/**
 * Why this ping wouldn't work, or null when it does. Discord posts a ping that
 * isn't allowed as plain text and notifies nobody, without an error, so it is
 * looked up first.
 */
async function whyNoPing(ping: { kind: "everyone" | "here" } | { kind: "role"; roleId: string }, place: Place): Promise<string | null> {
  if (ping.kind === "role") {
    // @everyone is in the list as a role with the server's own id.
    const role = ping.roleId === place.server.id ? undefined : (await new DiscordApi({ guildId: place.server.id }).guilds.listRoles()).find(({ id }) => id === ping.roleId);
    if (!role) return "that role isn't in your Discord server";
    if (role.mentionable) return null;
  } else if (!(await addedByMayPingEveryone(place))) {
    return `the Discord account that added the bot may not ping @${ping.kind} there itself`;
  }
  return (await botMayPing(place)) ? null : "the StreamWizard bot needs Mention Everyone in that channel for it";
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
