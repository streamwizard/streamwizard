import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { getInviteStats, recordMissedLeaves } from "@repo/supabase/queries/discord/servers/invites";
import type { Guild } from "discord.js";
import { serialized } from "@/lib/serialized";
import { dropMemberList, readMemberList } from "@/modules/members/member-list";
import { inviteTracker } from "./live-tracker";

// Whoever leaves while the bot isn't connected is never told to it. So once
// after every gap the people we count as "still here" are compared with the
// server's whole member list. Also in servers where the tracker is off: the id
// of somebody who came in is only kept while they are there.

/** Servers without a gap since this was done. A server the bot comes back to is a new Guild. */
const complete = new WeakSet<Guild>();

/** Leaves of this server may not have been saved: the next update, within the hour, compares again. */
export function expectMissedLeaves(guild: Guild): boolean {
  dropMemberList(guild);
  return complete.delete(guild);
}

/** Somebody left. The tracker being off makes no difference. */
export async function memberLeft(guild: Guild, discordUserId: string): Promise<void> {
  // Nothing before this: the same person can be back within a second.
  if (!(await inviteTracker.left(guild.id, discordUserId))) expectMissedLeaves(guild);
}

async function compareMembers(guild: Guild): Promise<void> {
  const counted = await getInviteStats(supabase, guild.id);
  // The whole list is a lot to ask for in a big server, so only when there is somebody to look for.
  // People of a crowd aren't in still_here: nobody knows through which link they came.
  if (!counted.some((link) => link.still_here > 0 || link.in_crowds > 0)) return;
  const { memberIds, askedAt } = await readMemberList(guild);
  await recordMissedLeaves(supabase, guild.id, memberIds, askedAt);
}

/** Counts who left while the bot was away, when that wasn't done yet. One server at a time, and nothing waits for it. */
export function countMissedLeaves(guild: Guild): void {
  if (complete.has(guild)) return;
  // First, so an outage during the comparison asks for a new one.
  complete.add(guild);
  void serialized("invites:missed-leaves", async () => {
    try {
      await compareMembers(guild);
    } catch (error) {
      expectMissedLeaves(guild);
      reportError(error, "discord-bot invites: missed leaves", { guildId: guild.id });
    }
  });
}
