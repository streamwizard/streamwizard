import type { DiscordMember } from "./discord-types";
import type { NeutralEvent } from "./types";

/**
 * What a workflow can use of an event, with what follows from the facts of a
 * Discord member. Days are counted when they are used, so a check after a wait
 * of a day sees the day.
 */

const DAY_MS = 86_400_000;
/** Longer than Discord exists, and far from what a date can't hold. */
const DAYS_MAX = 36_500;

/** The day counts of a member, each with the date it is counted from. */
export const MEMBER_DAYS = { daysInServer: "joinedAt", accountDays: "accountCreatedAt" } as const satisfies Record<string, keyof DiscordMember>;

export const daysAgo = (days: number, now: Date): string => new Date(now.getTime() - Math.min(Math.max(days, 0), DAYS_MAX) * DAY_MS).toISOString();

function daysSince(date: string | undefined, now: Date): number | null {
  const at = date === undefined ? Number.NaN : Date.parse(date);
  return Number.isNaN(at) ? null : Math.max(0, Math.floor((now.getTime() - at) / DAY_MS));
}

/** A fact the bot didn't know is null: empty in a text, and a check on it is never met. */
export function memberValues(member: DiscordMember, now: Date = new Date()) {
  return {
    ...member,
    roles: member.roles ?? null,
    isBoosting: member.isBoosting ?? null,
    daysInServer: daysSince(member.joinedAt, now),
    accountDays: daysSince(member.accountCreatedAt, now),
  };
}

/** The values of an event, as `event.` in a text or a check. */
export function eventValues({ type, data }: Pick<NeutralEvent, "type" | "data">, now?: Date): Record<string, unknown> {
  if (!("member" in data) || !data.member) return data;
  const values = { ...data, member: memberValues(data.member, now) };
  // Which link it was isn't always known, and an event from before this has none.
  return type === "discord.member_joined" ? { invite: null, ...values } : values;
}
