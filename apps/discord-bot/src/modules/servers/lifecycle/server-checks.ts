import type { Client } from "discord.js";
import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { supabase } from "@repo/supabase";
import { listAllServers, type ListedDiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import { startWorkLoop, type WorkLoop } from "@repo/work-loop";
import { env } from "@/lib/env";
import { dropServerAccess } from "../access";
import { forgetServer, syncServer } from "../sync-server";
import { serverGone, settleReturn, stopExpectingLinks } from "./arrivals";
import { checkManager } from "./manager-check";
import { saveServerDetails } from "./server-details";

// When the bot starts, and every hour after: goes through every streamer's
// server and sets right what no event told us. The bot was offline, an event
// got lost, a plan ended. It never leaves a server. Also right after an outage
// at Discord, for the same reason.

const INTERVAL_MS = 60 * 60_000;
/** After a check that failed as a whole: the database or Discord was away. */
const RETRY_MS = 5 * 60_000;
/** The most Discord gives in one answer. */
const PAGE = 200;

let loop: WorkLoop | null = null;
let retry: ReturnType<typeof setTimeout> | undefined;

/**
 * The ids of every server the bot is in, from Discord itself. Throws when any
 * part of the list can't be read or it can't be right: a server that isn't on
 * the list is taken for one the bot was removed from.
 */
async function listBotServers(client: Client<true>): Promise<Set<string>> {
  const ids = new Set<string>();
  for (let after = "0"; ; ) {
    const page = await client.guilds.fetch({ limit: PAGE, after });
    for (const id of page.keys()) {
      ids.add(id);
      if (BigInt(id) > BigInt(after)) after = id;
    }
    if (page.size < PAGE) break;
  }
  const own = env.DISCORD_GUILD_ID;
  if (own ? !ids.has(own) : ids.size === 0) throw new Error("Discord's list of the bot's servers isn't complete");
  return ids;
}

/** Whether the bot is in this server now. Going through every server takes a while, and it may have been added again since the list was read. */
async function isInServer(client: Client<true>, guildId: string): Promise<boolean> {
  return (await client.guilds.fetch({ limit: 1, after: String(BigInt(guildId) - 1n) })).has(guildId);
}

// One outage at Discord makes every server fail in the same way.
const mayReport = createReportThrottle({ intervalMs: 10 * 60_000 });

function report(error: unknown, guildId: string): void {
  if (mayReport(errorFingerprint(error))) reportError(error, "discord-bot servers: check", { guildId });
}

async function checkServer(client: Client<true>, { state, server }: ListedDiscordServer, present: ReadonlySet<string>): Promise<void> {
  const guildId = server.guild_id;
  if (!present.has(guildId)) {
    if (state !== "removed" && !(await isInServer(client, guildId))) await serverGone(guildId);
    return;
  }
  // Not there, or without its data: an outage at Discord. The next check gets it.
  const guild = client.guilds.cache.get(guildId);
  if (!guild?.available) return;

  if (state === "removed") return settleReturn(guild);
  await saveServerDetails(guild, server);
  // No answer changes nothing, also not that the rest is brought up to date.
  await checkManager(guild).catch((error) => report(error, guildId));
  dropServerAccess(guildId);
  await syncServer(guild);
}

async function checkServers(client: Client<true>, signal: AbortSignal): Promise<void> {
  // Our rows first: a server that is added for the first time in between isn't on this list, so it can't be taken for a gone one.
  const servers = await listAllServers(supabase);
  const present = await listBotServers(client);
  for (const listed of servers) {
    if (signal.aborted) return;
    try {
      await checkServer(client, listed, present);
    } catch (error) {
      report(error, listed.server.guild_id);
    }
  }
}

export function startServerChecks(client: Client<true>): void {
  loop ??= startWorkLoop({
    intervalMs: INTERVAL_MS,
    pass: (signal) => checkServers(client, signal),
    onError: (error) => {
      reportError(error, "discord-bot servers: checks");
      retry = setTimeout(() => loop?.wake(), RETRY_MS);
    },
  });
}

/** A server is back after an outage, and what happened there in the meantime was never told: its features start anew. */
export function serverIsBack(guildId: string): void {
  forgetServer(guildId);
  loop?.wake();
}

/** Waits for the server that is being checked. */
export async function stopServerChecks(): Promise<void> {
  stopExpectingLinks();
  clearTimeout(retry);
  await loop?.stop();
  loop = null;
}
