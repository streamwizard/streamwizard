import type { Guild } from "discord.js";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { releaseLeaverGrants, resumeJoinerGrants, syncMemberGrants } from "@repo/supabase/queries/discord/servers/role-grant-members";
import { addServerViewer, removeServerViewer, syncServerViewers } from "@repo/supabase/queries/discord/servers/viewers";
import { atMost } from "@/lib/at-most";
import { serialized } from "@/lib/serialized";
import { mayFinish, readServerAccess } from "@/modules/servers/access";
import { dropMemberList, leftDuringReading, readMemberList } from "./member-list";

// Which viewers who linked their Twitch account are in which streamer's server,
// and what happens to the roles they were given when they leave or come back.
// Joins and leaves tell it. What nobody told, because the bot was away or the
// database was, comes from comparing with the server's whole member list.

/** The last comparison of each server, done or not. One the bot comes back to is a new Guild. */
const comparisons = new WeakMap<Guild, { startedAt: number }>();
const twoAtOnce = atMost(2);

/** One change at a time per server, in the order Discord told them. */
export const inLine = <T>(guild: Guild, work: () => Promise<T>): Promise<T> => serialized(`members:${guild.id}`, work);

/** What is saved about a server's members may be wrong: the next update, within the hour, compares again. */
export function expectMissedMembers(guild: Guild): void {
  comparisons.delete(guild);
  dropMemberList(guild);
}

/** Whether we keep track of who is in a server. When we don't, or don't know, what happens there now isn't saved. */
async function keepsTrack(guild: Guild): Promise<boolean> {
  const access = await readServerAccess(guild.id);
  if (access?.kind === "own") return false;
  if (mayFinish(access)) return true;
  expectMissedMembers(guild);
  return false;
}

async function save(guild: Guild, work: () => Promise<void>): Promise<void> {
  await inLine(guild, async () => {
    if (!(await keepsTrack(guild))) return;
    try {
      await work();
    } catch (error) {
      expectMissedMembers(guild);
      throw error;
    }
  });
}

/** For everybody: a role from a reward or a workflow can wait for somebody who never linked. */
export const memberJoined = (guild: Guild, discordUserId: string): Promise<void> =>
  save(guild, async () => {
    await addServerViewer(supabase, guild.id, discordUserId);
    await resumeJoinerGrants(supabase, guild.id, discordUserId);
  });

export function memberLeft(guild: Guild, discordUserId: string): Promise<void> {
  leftDuringReading(guild, discordUserId);
  return save(guild, async () => {
    // In this order: as long as they count as being here, they are given back what now waits for them.
    await removeServerViewer(supabase, guild.id, discordUserId);
    await releaseLeaverGrants(supabase, guild.id, discordUserId);
  });
}

async function compare(guild: Guild, isCurrent: () => boolean): Promise<void> {
  // Not in line: joins and leaves don't wait for a list that takes minutes in a big server.
  const list = await readMemberList(guild);
  await save(guild, async () => {
    // Something was missed while the list was read. The next comparison has a newer one.
    if (!isCurrent()) return;
    const { memberIds, askedAt } = list;
    await syncServerViewers(supabase, guild.id, memberIds, askedAt);
    await syncMemberGrants(supabase, guild.id, memberIds, askedAt);
  });
}

/**
 * Compares a server with its whole member list, unless that was done and
 * nothing was missed since. With `orOlderThanMs` also when it was longer ago
 * than that. A few servers at a time, and nobody waits for it.
 */
export function compareMembers(guild: Guild, orOlderThanMs = Number.POSITIVE_INFINITY): void {
  const last = comparisons.get(guild);
  if (last && Date.now() - last.startedAt < orOlderThanMs) return;
  // Before it starts, so a gap during the comparison asks for a new one.
  const comparison = { startedAt: Date.now() };
  comparisons.set(guild, comparison);
  void twoAtOnce(async () => {
    // The bot left it while it was in line.
    if (guild.client.guilds.cache.get(guild.id) !== guild) return;
    try {
      await compare(guild, () => comparisons.get(guild) === comparison);
    } catch (error) {
      expectMissedMembers(guild);
      reportError(error, "discord-bot members: compare", { guildId: guild.id });
    }
  });
}
