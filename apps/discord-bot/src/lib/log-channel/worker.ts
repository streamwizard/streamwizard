import type { Client, SendableChannels } from "discord.js";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { TtlCache } from "@repo/ttl-cache";
import {
  claimPlatformEvents,
  completePlatformEvent,
  listLogRoutings,
  releasePlatformEventLocks,
  resolveLogRoute,
  type LogRouting,
  type PlatformEvent,
  type PlatformEventOutcome,
} from "@repo/supabase/queries/platform/events";
import { startWorkLoop, type WorkLoop } from "@repo/work-loop";
import { env } from "../env";
import { isOwnGuild } from "../own-guild";
import { sendLogMessage } from "./message";

// Delivers platform events (SW-334) to the StreamWizard log channel.
//
// platform_events is the queue. A Realtime insert wakes the worker straight
// away; the poll catches anything Realtime missed (bot offline, dropped
// socket). Each row is claimed with a lease, posted, then marked delivered.
// If the bot dies between posting and marking, the row is claimed again when
// its lease runs out, and the message nonce makes Discord return the first
// message instead of posting a second one. A row claimed 12 times without a
// result is marked failed by the next claim.

const BATCH_SIZE = 20;
const LEASE_SECONDS = 60;
const POLL_MS = 30_000;
const SETTINGS_TTL_MS = 60_000;

let started = false;
let loop: WorkLoop | null = null;
let realtime: ReturnType<typeof supabase.channel> | null = null;
const routingCache = new TtlCache<LogRouting[]>({ ttlMs: SETTINGS_TTL_MS });

/** Call after the dashboard saves log settings so the next event re-reads them. */
export function invalidateLogSettingsCache(): void {
  routingCache.clear();
}

async function getRoutings(): Promise<LogRouting[]> {
  return (await routingCache.fetch("all", () => listLogRoutings(supabase))) ?? [];
}

/**
 * Routing for the StreamWizard server, the only one with a log channel. Server
 * events carry their guild id; platform events (signups, plans, bans) have none
 * and are StreamWizard's own, so log settings of any other server are ignored.
 */
export async function getLogRoutingFor(client: Client, guildId?: string | null): Promise<LogRouting | null> {
  const routings = (await getRoutings()).filter(
    (routing) => isOwnGuild(routing.guildId) && client.guilds.cache.has(routing.guildId),
  );
  if (guildId) return routings.find((routing) => routing.guildId === guildId) ?? null;
  return (
    routings.find((routing) => routing.defaultChannelId || Object.values(routing.events).some((e) => e?.channelId)) ??
    null
  );
}

/** Every channel a log posts to, so message events there aren't logged again. */
export async function getLogChannelIds(client: Client, guildId: string): Promise<Set<string>> {
  const routing = await getLogRoutingFor(client, guildId);
  if (!routing) return new Set();
  return new Set(
    [routing.defaultChannelId, ...Object.values(routing.events).map((e) => e?.channelId)].filter(
      (id): id is string => !!id,
    ),
  );
}

function payloadGuildId(event: PlatformEvent): string | null {
  const payload = event.payload;
  return payload && typeof payload === "object" && !Array.isArray(payload) && typeof payload.guild_id === "string"
    ? payload.guild_id
    : null;
}

export async function deliverPlatformEvent(client: Client, event: PlatformEvent): Promise<PlatformEventOutcome> {
  const routing = await getLogRoutingFor(client, payloadGuildId(event));
  if (!routing) return { status: "skipped", reason: "No log channel set" };
  const route = resolveLogRoute(routing, event.event_type);
  if (!route.enabled) return { status: "skipped", reason: "Event type is turned off" };
  if (!route.channelId) return { status: "skipped", reason: "No log channel set" };

  const channel = await client.channels.fetch(route.channelId).catch(() => null);
  if (!channel?.isSendable() || channel.isDMBased() || channel.guildId !== routing.guildId) {
    return { status: "failed", error: `Log channel ${route.channelId} not found, or the bot can't post there` };
  }

  const message = await sendLogMessage(channel as SendableChannels, event, env.WEB_ADMIN_URL);
  return { status: "delivered", discordMessageId: message.id };
}

async function drain(client: Client, signal: AbortSignal): Promise<void> {
  while (!signal.aborted && client.isReady()) {
    const events = await claimPlatformEvents(supabase, BATCH_SIZE, LEASE_SECONDS);

    for (const event of events) {
      // The rest is claimed again when its lease runs out.
      if (signal.aborted) return;
      let outcome: PlatformEventOutcome;
      try {
        outcome = await deliverPlatformEvent(client, event);
      } catch (error) {
        reportError(error, "discord-bot log-channel: deliver", { eventId: event.id, type: event.event_type });
        outcome = { status: "failed", error: error instanceof Error ? error.message : String(error) };
      }
      if (outcome.status === "failed") {
        console.warn(`[log-channel] Event #${event.id} (${event.event_type}) failed: ${outcome.error}`);
      }
      // A failure here leaves the lease to run out; the retry is deduplicated by the nonce.
      await completePlatformEvent(supabase, event.id, outcome).catch((error) =>
        reportError(error, "discord-bot log-channel: complete", { eventId: event.id }),
      );
    }

    if (events.length < BATCH_SIZE) return;
  }
}

function subscribe(): void {
  realtime = supabase
    .channel("platform-events-log")
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "platform_events" }, () => loop?.wake())
    .subscribe((status, error) => {
      if (status === "SUBSCRIBED") loop?.wake();
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        // supabase-js rejoins on its own; the poll covers the gap.
        console.warn(`[log-channel] Realtime ${status}${error ? `: ${error.message}` : ""}`);
      }
    });
}

export async function startLogWorker(client: Client): Promise<void> {
  if (started) return;
  started = true;

  // A lease that has run out is from a process that died. One still running
  // stays: during a deploy the previous copy can still be posting.
  try {
    const released = await releasePlatformEventLocks(supabase);
    if (released) console.log(`[log-channel] Released ${released} event(s) left mid-delivery`);
  } catch (error) {
    reportError(error, "discord-bot log-channel: release locks");
  }

  // Stopped while the leases were being released.
  if (!started) return;

  subscribe();
  loop = startWorkLoop({
    intervalMs: POLL_MS,
    pass: (signal) => drain(client, signal),
    onError: (error) => reportError(error, "discord-bot log-channel: drain"),
  });
  console.log("[log-channel] Worker started");
}

/** Stops polling, waits for the current delivery to finish and closes the Realtime channel. */
export async function stopLogWorker(): Promise<void> {
  if (!started) return;
  started = false;
  await loop?.stop();
  loop = null;
  if (realtime) {
    await supabase.removeChannel(realtime).catch(() => undefined);
    realtime = null;
  }
}
