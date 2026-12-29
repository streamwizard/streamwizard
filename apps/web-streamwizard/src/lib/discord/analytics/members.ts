import type { MemberGroup, MemberNumbers } from "@repo/supabase/queries/discord/servers/member-numbers";
import { shareText } from "./insights";
import { count, voiceTime } from "./numbers";

/** One line of the list. What somebody is called comes from Discord each time: we don't save it. */
export interface ListedMember extends MemberNumbers {
  /** Null: the bot didn't answer. */
  name: string | null;
  avatarUrl: string | null;
}

export const MEMBER_METRICS = [
  { key: "messages", label: "Messages" },
  { key: "voice_seconds", label: "Voice" },
  { key: "reactions", label: "Reactions" },
  { key: "active_days", label: "Active days" },
] as const;

export type MemberMetric = (typeof MEMBER_METRICS)[number]["key"];

export const memberValueText = (metric: MemberMetric, value: number): string => {
  if (metric === "voice_seconds") return voiceTime(value);
  return metric === "active_days" ? `${count(value)} ${value === 1 ? "day" : "days"}` : count(value);
};

/** How many are in each list. All four together fit in one question to Discord, which takes a hundred. */
export const TOP_MEMBERS = 25;

export const rankMembers = <Member extends MemberNumbers>(all: readonly Member[], metric: MemberMetric): Member[] =>
  all
    .filter((member) => member[metric] > 0)
    .toSorted((a, b) => b[metric] - a[metric] || b.messages - a.messages)
    .slice(0, TOP_MEMBERS);

export interface MemberGroups {
  /** Everybody who did something. */
  active: number;
  groups: { key: string; name: string; when: string; members: number }[];
}

/** Regulars, people who come now and then, and who came once. `days`: how long the period is. */
export function memberGroups(rows: readonly MemberGroup[], days: number): MemberGroups {
  const regular = Math.ceil(days / 3);
  const sum = (from: number, to: number) => rows.filter(({ active_days }) => active_days >= from && active_days <= to).reduce((total, { members }) => total + members, 0);
  return {
    active: sum(1, days),
    groups: [
      { key: "regular", name: "Regulars", when: `${regular} days or more`, members: sum(regular, days) },
      { key: "sometimes", name: "Now and then", when: regular === 3 ? "2 days" : `2 to ${regular - 1} days`, members: sum(2, regular - 1) },
      { key: "once", name: "Once", when: "1 day", members: sum(1, 1) },
    ],
  };
}

/** How many of the members did something. Null when nobody did. */
export function activeSentence(active: number, members: number | null): string | null {
  if (active === 0) return null;
  const people = `${count(active)} ${active === 1 ? "member" : "members"}`;
  if (!members || members < active) return `${people} wrote, reacted or talked.`;
  return `${people} wrote, reacted or talked, out of ${count(members)}. That is ${shareText(active, members)}.`;
}

/** Below this the first three are most of the server anyway. */
const ENOUGH_MEMBERS = 10;

/** Whether the server leans on a few people. Null when it is too small to say. */
export function topThreeSentence(all: readonly MemberNumbers[], messages: number, active: number): string | null {
  const three = rankMembers(all, "messages").slice(0, 3);
  if (active < ENOUGH_MEMBERS || three.length < 3 || messages === 0) return null;
  const written = three.reduce((total, member) => total + member.messages, 0);
  const share = shareText(Math.min(written, messages), messages);
  return `The first three wrote ${share} of all messages.`;
}
