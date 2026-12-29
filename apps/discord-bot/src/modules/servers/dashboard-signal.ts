import type { GuildChannel, Role } from "discord.js";
import { type DISCORD_ACTIVITY_EVENT, DISCORD_SERVER_CHANGED_EVENT, type DiscordServerChanged } from "@repo/schemas/discord-live";
import { reportError } from "@repo/sentry";
import { createReportThrottle } from "@repo/sentry/throttle";
import { broadcastToUser } from "@repo/ws-client";
import { env } from "@/lib/env";
import { readServerAccess } from "./access";

// Tells the open dashboard of a streamer that a channel or role of their server
// changed, so its lists are right without a reload. Best effort: the dashboard
// also looks when somebody comes back to its tab.

/** How long it waits for more changes: Discord sends one event for every role or channel that moves. */
const SETTLE_MS = 1_500;
/**
 * The dashboard may use an answer of Discord that is a second old (LIVE_MS in
 * web-streamwizard's discord-lists.ts), so a message counts for changes that are
 * older than that. A younger one gets another message.
 */
const TOO_YOUNG_MS = 1_100;

/** The servers that are waiting, and when something last changed there. */
const waiting = new Map<string, { lastChange: number }>();
const mayReport = createReportThrottle({ intervalMs: 10 * 60_000 });

/** Sends one message to whoever has this server. Never throws: what can't be sent is reported once in a while. */
export async function tellDashboard(guildId: string, event: typeof DISCORD_SERVER_CHANGED_EVENT | typeof DISCORD_ACTIVITY_EVENT): Promise<void> {
  if (!env.WS_SERVER_URL) return;
  const access = await readServerAccess(guildId);
  if (access?.kind !== "active") return;
  const payload: DiscordServerChanged = { guild_id: guildId };
  const result = await broadcastToUser(access.server.server.user_id, event, payload, { wsServerUrl: env.WS_SERVER_URL });
  if (result.ok || result.reason === "unconfigured" || !mayReport(result.reason)) return;
  const error = result.reason === "status" ? new Error(`ws-server answered ${result.status}`) : result.error;
  reportError(error, "discord-bot servers: tell dashboard", { guildId });
}

function wait(guildId: string): void {
  const state = { lastChange: Date.now() };
  waiting.set(guildId, state);
  setTimeout(() => {
    waiting.delete(guildId);
    if (Date.now() - state.lastChange < TOO_YOUNG_MS) wait(guildId);
    void tellDashboard(guildId, DISCORD_SERVER_CHANGED_EVENT);
  }, SETTLE_MS).unref();
}

/** Something the dashboard shows about this server is different. Without ws-server's address nothing is sent. */
export function serverChanged(guildId: string): void {
  if (!env.WS_SERVER_URL) return;
  const state = waiting.get(guildId);
  if (state) state.lastChange = Date.now();
  else wait(guildId);
}

const ofChannel = ({ name, type, parentId, rawPosition, permissionOverwrites }: GuildChannel) =>
  JSON.stringify([
    name,
    type,
    parentId,
    rawPosition,
    [...permissionOverwrites.cache.values()].map(({ id, allow, deny }) => `${id} ${allow.bitfield} ${deny.bitfield}`).sort(),
  ]);

const ofRole = ({ name, color, rawPosition, mentionable, permissions }: Role) =>
  JSON.stringify([name, color, rawPosition, mentionable, String(permissions.bitfield)]);

/** Whether the dashboard shows the difference. A new topic or slow mode isn't one. */
export const channelLooksDifferent = (before: GuildChannel, after: GuildChannel): boolean => ofChannel(before) !== ofChannel(after);
export const roleLooksDifferent = (before: Role, after: Role): boolean => ofRole(before) !== ofRole(after);
