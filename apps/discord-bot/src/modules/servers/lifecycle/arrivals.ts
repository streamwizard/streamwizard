import type { Guild } from "discord.js";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { isDiscordLimitError } from "@repo/supabase/queries/discord/servers/limits";
import { getServer, getServerBlock, markServerRemoved, markServerReturned } from "@repo/supabase/queries/discord/servers/servers";
import { serialized } from "@/lib/serialized";
import { dropServerAccess, getServerAccess, isOwnServer } from "../access";
import { forgetServer, syncServer } from "../sync-server";
import { leaveServer } from "./leave-server";
import { adderMayManage } from "./manager-check";

// The bot comes into a server, and goes out of one.
//
// Somebody who adds the bot on our site is linked to the server right after
// Discord let the bot in. So the bot waits a little before it looks whose
// server it is in. One that stays nobody's is left again.

/** Long enough for our site to link the server. */
const WAIT_MS = 30_000;
/** After a question that got no answer. */
const RETRY_MS = 5 * 60_000;

const waiting = new Map<string, ReturnType<typeof setTimeout>>();

/** One thing at a time for a server that comes and goes. */
const inTurn = <T>(guildId: string, fn: () => Promise<T>) => serialized(`arrival:${guildId}`, fn);

/**
 * The bot was invited back with Discord's own button: the server goes on for
 * the account that had it. Only when that account's Discord user may still
 * manage it, staff didn't switch the bot off there and the plan has room.
 */
async function giveBack(guild: Guild): Promise<boolean> {
  const server = await getServer(supabase, guild.id);
  if (!server?.removed_at) return false;
  if (await getServerBlock(supabase, guild.id)) return false;
  if (!(await adderMayManage(server))) return false;
  try {
    return (await markServerReturned(supabase, { guildId: guild.id, name: guild.name, iconHash: guild.icon })) === "linked";
  } catch (error) {
    if (isDiscordLimitError(error)) return false;
    throw error;
  }
}

/**
 * Looks whose server the bot is in. `mayLeave` is only for a server the bot was
 * just added to. Throws when the database or Discord couldn't be asked: the bot
 * stays then.
 */
function settleArrival(guild: Guild, { mayLeave }: { mayLeave: boolean }): Promise<void> {
  return inTurn(guild.id, async () => {
    if (!guild.client.guilds.cache.has(guild.id)) return;
    dropServerAccess(guild.id);
    const { kind } = await getServerAccess(guild.id);
    // An ended server still belongs to somebody. The job that ends servers lets go of it after a while.
    if (kind !== "none" || (await giveBack(guild))) {
      dropServerAccess(guild.id);
      await syncServer(guild);
    } else if (mayLeave) {
      await leaveServer(guild.id);
    }
  });
}

/** The bot was just added to a server. */
export function expectLink(guild: Guild, waitMs = WAIT_MS, mayLeave = true): void {
  stopWaiting(guild.id);
  const timer = setTimeout(() => {
    waiting.delete(guild.id);
    void settleArrival(guild, { mayLeave }).catch((error) => {
      reportError(error, "discord-bot servers: new server", { guildId: guild.id });
      expectLink(guild, RETRY_MS, mayLeave);
    });
  }, waitMs);
  waiting.set(guild.id, timer);
}

/**
 * The check found the bot in a server it was removed from. Somebody may be
 * linking it to their account right now, so a server the bot was only just
 * added to gets its half minute here too. The bot never leaves it.
 */
export async function settleReturn(guild: Guild): Promise<void> {
  if (waiting.has(guild.id)) return;
  const leftMs = guild.joinedTimestamp + WAIT_MS - Date.now();
  if (leftMs > 0) expectLink(guild, Math.min(leftMs, WAIT_MS), false);
  else await settleArrival(guild, { mayLeave: false });
}

function stopWaiting(guildId: string): void {
  clearTimeout(waiting.get(guildId));
  waiting.delete(guildId);
}

/** At shutdown. A server that was still waiting is looked at by the check after the next start, which never leaves one. */
export function stopExpectingLinks(): void {
  for (const guildId of [...waiting.keys()]) stopWaiting(guildId);
}

/** The bot left a server or was removed from it. Not for an outage: the bot is still in that server. */
export async function serverGone(guildId: string): Promise<void> {
  stopWaiting(guildId);
  if (await isOwnServer(guildId)) return;
  await inTurn(guildId, async () => {
    // Also when saving fails: the hourly check saves it then.
    forgetServer(guildId);
    await markServerRemoved(supabase, guildId);
    dropServerAccess(guildId);
  });
}
