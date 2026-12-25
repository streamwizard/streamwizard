import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { getServer, getServerState, type DiscordServerState } from "@repo/supabase/queries/discord/servers/servers";
import { DISCORD_SERVER_SWITCHES, switchColumn, type DiscordServerFeature } from "@repo/supabase/queries/discord/servers/settings";
import { getTicketSettings } from "@repo/supabase/queries/tickets/tickets";
import { TtlCache } from "@repo/ttl-cache";
import { env } from "@/lib/env";

// What the bot may do in a server. This is the one place that decides; every
// handler, job and route asks it before it does something.
//
//   own     StreamWizard's own server: everything, with its own settings
//   active  a streamer's server: what is switched on
//   ended   a streamer's server without a plan or without access. Nothing new
//           starts, what is running still finishes
//   none    any other server: nothing is saved, nothing is sent

/** A streamer's server the bot is in. */
export interface StreamerServerAccess {
  kind: "active" | "ended";
  server: DiscordServerState;
  /** What the owner switched on, tickets included. Ask mayStart(), which also looks at `kind`. */
  switchedOn: ReadonlySet<DiscordServerFeature>;
}

export type ServerAccess = { kind: "own" } | StreamerServerAccess | { kind: "none" };

const TTL_MS = 60_000;
const cache = new TtlCache<ServerAccess>({ ttlMs: TTL_MS });

/** What StreamWizard's own server has too, with a switch in that feature's own settings. */
const ALSO_IN_OWN_SERVER: ReadonlySet<DiscordServerFeature> = new Set(["tickets", "voice"]);

async function loadAccess(guildId: string): Promise<ServerAccess> {
  // Together: a button or command has to be answered within three seconds, and waits for this.
  const [server, tickets] = await Promise.all([getServerState(supabase, guildId), getTicketSettings(supabase, guildId)]);
  if (!server) {
    // Only on a developer's machine: without DISCORD_GUILD_ID a server no streamer added is our own.
    const ours = !env.DISCORD_GUILD_ID && (await getServer(supabase, guildId)) === null;
    return { kind: ours ? "own" : "none" };
  }
  const switchedOn = new Set<DiscordServerFeature>(DISCORD_SERVER_SWITCHES.filter((name) => server.settings[switchColumn(name)]));
  if (tickets?.enabled) switchedOn.add("tickets");
  return { kind: server.state, server, switchedOn };
}

/** What the bot may do in a server, up to a minute old. Throws when the database can't be asked. */
export async function getServerAccess(guildId: string): Promise<ServerAccess> {
  if (guildId === env.DISCORD_GUILD_ID) return { kind: "own" };
  // The loader never gives null; this only narrows the type.
  return (await cache.fetch(guildId, () => loadAccess(guildId))) ?? { kind: "none" };
}

// The question comes with every message, so a database that is away is reported once in a while.
const mayReport = createReportThrottle({ intervalMs: 10 * 60_000 });

/**
 * The same for a handler that can't answer anybody. Null when the database
 * couldn't be asked, which is reported here. That isn't a "no": do nothing now,
 * and don't undo anything either.
 */
export async function readServerAccess(guildId: string): Promise<ServerAccess | null> {
  try {
    return await getServerAccess(guildId);
  } catch (error) {
    if (mayReport(errorFingerprint(error))) reportError(error, "discord-bot servers: read access", { guildId });
    return null;
  }
}

/** Whether this is StreamWizard's own server. Without a question to the database wherever DISCORD_GUILD_ID is set. */
export async function isOwnServer(guildId: string): Promise<boolean> {
  if (env.DISCORD_GUILD_ID) return guildId === env.DISCORD_GUILD_ID;
  return (await readServerAccess(guildId))?.kind === "own";
}

/** Whether something new may start for a feature: a ticket, a voice channel, a post. */
export function mayStart(access: ServerAccess | null, feature: DiscordServerFeature): boolean {
  if (access?.kind === "own") return ALSO_IN_OWN_SERVER.has(feature);
  return access?.kind === "active" && access.switchedOn.has(feature);
}

/** Whether what is already running may go on and finish, also after a switch went off or the plan ended. */
export function mayFinish(access: ServerAccess | null): boolean {
  return access !== null && access.kind !== "none";
}

/** Something about the server changed: the next question reads it again. */
export function dropServerAccess(guildId: string): void {
  cache.delete(guildId);
}
