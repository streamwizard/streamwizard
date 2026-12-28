import type { NeutralEventOf, SubTier } from "../events/types";
import type { Audience } from "./schema";

/**
 * Does a chatter pass a trigger's "Who can use this?" rule? Badges decide
 * what they can (free, already in the event); the lookups run only when a
 * rule needs something badges don't carry, so an "everyone" command never
 * calls Twitch.
 */

type ChatEvent = NeutralEventOf<"stream.chat_message">;

export type AudienceLookups = {
  /** When the chatter followed the channel, or null when they don't follow. */
  followedAt(userId: string): Promise<Date | null>;
  /** The chatter's sub tier, or null when they aren't subscribed. */
  subTier(userId: string): Promise<SubTier | null>;
  /** Whether they are an editor of the channel. Editors have no badge in chat. */
  isEditor(userId: string): Promise<boolean>;
};

export type AudienceDecision = { allowed: true } | { allowed: false; reason: string };

type BadgeFacts = {
  sets: Set<string>;
  /** Months from the subscriber or founder badge's info, 0 when absent. */
  subMonths: number;
  /** Tier from the subscriber badge id (2xxx tier 2, 3xxx tier 3), null when it doesn't say. */
  badgeTier: SubTier | null;
};

function badgeFacts(badges: ChatEvent["data"]["badges"]): BadgeFacts {
  const sets = new Set(badges.map((b) => b.setId));
  const sub = badges.find((b) => b.setId === "subscriber" || b.setId === "founder");
  const subMonths = Number.parseInt(sub?.info ?? "", 10);
  const subBadge = badges.find((b) => b.setId === "subscriber");
  // Custom tier badges use ids like "2012" (tier 2, 12 months) and "3000".
  const id = subBadge?.id ?? "";
  const badgeTier: SubTier | null = /^\d{4}$/.test(id) ? (id[0] === "3" ? "3" : id[0] === "2" ? "2" : null) : null;
  return { sets, subMonths: Number.isFinite(subMonths) ? subMonths : 0, badgeTier };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** A tier Twitch named is the one the rule asks for, or higher. Null: not subscribed. */
export const hasSubTier = (rule: Pick<Audience, "minSubTier">, tier: SubTier | null): boolean => tier !== null && Number(tier) >= Number(rule.minSubTier);

/** Null: doesn't follow. */
export const hasFollowedLongEnough = (rule: Pick<Audience, "minFollowDays">, followedAt: Date | null, now: number): boolean =>
  followedAt !== null && now - followedAt.getTime() >= rule.minFollowDays * DAY_MS;

async function roleMatches(
  role: Audience["roles"][number],
  rule: Audience,
  event: ChatEvent,
  facts: BadgeFacts,
  lookups: AudienceLookups,
  now: number,
): Promise<boolean> {
  const userId = event.data.user.id;
  switch (role) {
    case "everyone":
      return true;
    case "broadcaster":
      return userId === event.broadcasterId || facts.sets.has("broadcaster");
    case "moderator":
      return facts.sets.has("moderator") || facts.sets.has("lead_moderator");
    case "lead_moderator":
      return facts.sets.has("lead_moderator");
    case "editor":
      return lookups.isEditor(userId);
    case "vip":
      return facts.sets.has("vip");
    case "founder":
      return facts.sets.has("founder");
    case "artist":
      return facts.sets.has("artist-badge");
    case "subscriber": {
      // Founders keep their founder badge instead of the sub badge while subscribed.
      if (!facts.sets.has("subscriber") && !facts.sets.has("founder")) return false;
      if (facts.subMonths < rule.minSubMonths) return false;
      if (rule.minSubTier === "1") return true;
      return hasSubTier(rule, facts.badgeTier ?? (await lookups.subTier(userId)));
    }
    case "follower":
      return hasFollowedLongEnough(rule, await lookups.followedAt(userId), now);
  }
}

/**
 * Whether one of the checks says yes. One that fails, like a role we may not
 * look up yet, only counts when no other says yes: a failure is never a no.
 */
export async function anyMatches<T>(items: readonly T[], matches: (item: T) => Promise<boolean>): Promise<boolean> {
  let failed: { error: unknown } | null = null;
  for (const item of items) {
    try {
      if (await matches(item)) return true;
    } catch (error) {
      failed ??= { error };
    }
  }
  if (failed) throw failed.error;
  return false;
}

// Cheap badge checks first, Helix-backed ones last.
const ROLE_ORDER: Record<Audience["roles"][number], number> = {
  everyone: 0,
  broadcaster: 1,
  lead_moderator: 2,
  moderator: 3,
  vip: 4,
  founder: 5,
  artist: 6,
  subscriber: 7,
  follower: 8,
  editor: 9,
};

export async function checkAudience(
  rule: Audience,
  event: ChatEvent,
  lookups: AudienceLookups,
  now: number = Date.now(),
): Promise<AudienceDecision> {
  const userId = event.data.user.id;
  const shared = event.data.sourceBroadcasterId !== null && event.data.sourceBroadcasterId !== event.broadcasterId;
  if (shared && !rule.allowSharedChat) return { allowed: false, reason: "The message came from another channel in shared chat." };
  if (rule.blockUsers.some((u) => u.id === userId)) return { allowed: false, reason: "This person is on the never-allow list." };
  if (rule.allowUsers.some((u) => u.id === userId)) return { allowed: true };

  const facts = badgeFacts(event.data.badges);
  const roles = [...rule.roles].sort((a, b) => ROLE_ORDER[a] - ROLE_ORDER[b]);
  if (await anyMatches(roles, (role) => roleMatches(role, rule, event, facts, lookups, now))) return { allowed: true };
  return { allowed: false, reason: "This person isn't in the group allowed to use it." };
}
