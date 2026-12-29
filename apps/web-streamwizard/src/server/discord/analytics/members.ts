import "server-only";

import { MEMBER_NAMES_MAX } from "@repo/discord-bot-client/contract";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import type { DayRange } from "@repo/supabase/queries/discord/servers/analytics";
import { getMemberGroups, listTopMembers, type MemberGroup, type MemberNumbers } from "@repo/supabase/queries/discord/servers/member-numbers";
import { type ListedMember, TOP_MEMBERS } from "@/lib/discord/analytics/members";
import { type AnalyticsView, dayIn, periodOf } from "@/lib/discord/analytics/periods";
import { discordBot } from "@/server/discord/servers/bot";

export interface LoadedMembers {
  /** Whoever is in one of the lists. */
  members: ListedMember[];
  /** How many did something on how many days. */
  groups: MemberGroup[];
}

/** What they are called right now. We don't keep names, so only the bot knows. */
async function withNames(guildId: string, members: MemberNumbers[]): Promise<ListedMember[]> {
  if (members.length === 0) return [];
  const answer = await discordBot.readMemberNames(guildId, members.slice(0, MEMBER_NAMES_MAX).map(({ user_id }) => user_id));
  if (!answer.ok) return members.map((member) => ({ ...member, name: null, avatarUrl: null }));
  const known = new Map(answer.data.members.map((member) => [member.id, member]));
  // Whoever just left the server is on their way out of the database too.
  return members.flatMap((member) => {
    const found = known.get(member.user_id);
    return found ? [{ ...member, name: found.name, avatarUrl: found.avatarUrl }] : [];
  });
}

const daysOf = (view: AnalyticsView, timeZone: string): DayRange => {
  const today = dayIn(timeZone, new Date());
  return { from: view.key === "today" ? today : periodOf(view, timeZone).from, to: today };
};

/** The most active members, and how many there are. Never cached: somebody can say no at any moment. */
export async function loadMembers(guildId: string, view: AnalyticsView, timeZone: string): Promise<LoadedMembers> {
  const days = daysOf(view, timeZone);
  const [top, groups] = await Promise.all([listTopMembers(supabaseAdmin, guildId, days, TOP_MEMBERS), getMemberGroups(supabaseAdmin, guildId, days)]);
  return { members: await withNames(guildId, top), groups };
}
