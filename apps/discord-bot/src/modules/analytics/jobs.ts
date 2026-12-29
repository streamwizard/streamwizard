import type { Client } from "discord.js";
import { supabase } from "@repo/supabase";
import { DISCORD_ACTIVITY_EVENT } from "@repo/schemas/discord-live";
import { addDiscordActivity, type ActivityBatch, type ServerActivity } from "@repo/supabase/queries/discord/servers/analytics";
import { listActiveServerIds } from "@repo/supabase/queries/discord/servers/servers";
import { startWorkLoop, type WorkLoop } from "@repo/work-loop";
import { readServerAccess } from "@/modules/servers/access";
import { tellDashboard } from "@/modules/servers/dashboard-signal";
import { activity } from "./counter";
import { eraseDeparted } from "./departed";
import { reportAnalyticsError } from "./report";
import { countVoice } from "./voice";
import { countsHere } from "./where";

// Every minute: who is talking, and then everything that was counted goes to
// the database. Also for a server where nothing happened, so a quiet minute
// isn't the same as one in which the bot was off.
//
// In between, every few seconds: what somebody wrote and who joined, only for the
// servers where that happened. So an open dashboard shows it right away.

const ROUND_MS = 60_000;
/** The dashboard asks no more often than this either (MIN_GAP_MS in web-streamwizard's watch-changes.ts). */
const NEWS_MS = 5_000;
/** A round that comes late counts as two minutes at most: nobody knows what happened in the rest. */
const LONGEST_ROUND_S = 120;
/** Per call: the database adds all of them up in one go. */
const SERVERS_PER_BATCH = 200;
/** What still isn't saved then goes: one batch the database can't take may not hold up the rest forever. */
const KEEP_UNSAVED_MS = 60 * 60_000;
const STOP_MS = 2500;

/** What was counted and isn't saved yet. The same batch goes again, so it counts once. */
let unsaved: ActivityBatch[] = [];
let lastRound: number | null = null;
let lastRoundTried = -Infinity;

async function saveCounts(now: number): Promise<void> {
  unsaved = unsaved.filter(({ at }) => now - at.getTime() < KEEP_UNSAVED_MS);
  while (unsaved[0]) {
    const { servers } = unsaved[0];
    await addDiscordActivity(supabase, unsaved[0]);
    unsaved = unsaved.slice(1);
    for (const { guild_id, joins, leaves, channels } of servers) {
      if (joins + leaves + channels.length > 0) void tellDashboard(guild_id, DISCORD_ACTIVITY_EVENT);
    }
  }
}

/**
 * What one server has, for the last `seconds`; 0 is between two rounds. Null when
 * this is off there, and when Discord has an outage or something failed: then what
 * was counted stays for the next time.
 */
async function takeCounts(client: Client<true>, guildId: string, seconds: number): Promise<ServerActivity | null> {
  const guild = client.guilds.cache.get(guildId);
  if (!guild?.available) return null;
  try {
    const access = await readServerAccess(guildId);
    if (!countsHere(access)) {
      if (access) activity.forget(guildId);
      return null;
    }
    if (seconds > 0) await countVoice(guild, access, seconds, activity);
    return { ...activity.take(guildId), seconds, members: guild.memberCount, boosts: guild.premiumSubscriptionCount ?? 0 };
  } catch (error) {
    reportAnalyticsError(error, guildId);
    return null;
  }
}

/** One round. What can't be saved waits for the next one. */
export async function saveActivity(client: Client<true>, now = Date.now()): Promise<void> {
  lastRoundTried = now;
  await saveCounts(now);
  const guildIds = await listActiveServerIds(supabase, "analytics");
  const seconds = Math.min(Math.round((now - (lastRound ?? now)) / 1000), LONGEST_ROUND_S);
  lastRound = now;

  await saveServers(client, guildIds, seconds, now);
}

async function saveServers(client: Client<true>, guildIds: Iterable<string>, seconds: number, now: number): Promise<void> {
  const servers: ServerActivity[] = [];
  for (const guildId of guildIds) {
    const server = await takeCounts(client, guildId, seconds);
    if (server) servers.push(server);
  }
  for (let i = 0; i < servers.length; i += SERVERS_PER_BATCH) {
    unsaved.push({ id: crypto.randomUUID(), at: new Date(now), servers: servers.slice(i, i + SERVERS_PER_BATCH) });
  }
  await saveCounts(now);
  await eraseDeparted();
}

/** Between two rounds: only what happened. While the database is away it waits for the round, which tries again. */
export async function saveNews(client: Client<true>, now = Date.now()): Promise<void> {
  if (unsaved.length === 0) await saveServers(client, activity.busyServers(), 0, now);
}

const pass = (client: Client<true>, now = Date.now()): Promise<void> => (now - lastRoundTried >= ROUND_MS ? saveActivity(client, now) : saveNews(client, now));

let loop: WorkLoop | null = null;
let connected: Client<true> | null = null;

/** Once the bot is connected. A second call does nothing. */
export function startAnalytics(client: Client<true>): void {
  connected = client;
  loop ??= startWorkLoop({ intervalMs: NEWS_MS, pass: () => pass(client), onError: (error) => reportAnalyticsError(error) });
}

/** Saves what was counted since the last round. Gives up after a few seconds: that costs a minute at most. */
export async function stopAnalytics(): Promise<void> {
  const [running, client] = [loop, connected];
  loop = null;
  if (!running || !client) return;
  const lastSave = running
    .stop()
    .then(() => saveActivity(client))
    .catch((error: unknown) => reportAnalyticsError(error));
  await Promise.race([lastSave, Bun.sleep(STOP_MS)]);
}

/** Only for tests: as if the bot just started. */
export function resetAnalytics(): void {
  unsaved = [];
  lastRound = null;
  lastRoundTried = -Infinity;
}
