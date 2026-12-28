import { z } from "zod";

/**
 * "Who can use this?" on the chat command / chat message trigger. Commands
 * use the same rule and the same check. The chat badges decide first, with a
 * Helix lookup only when a badge can't (follow age, exact sub tier, editors).
 */

export const AUDIENCE_ROLES = [
  "everyone",
  "follower",
  "subscriber",
  "vip",
  "moderator",
  "lead_moderator",
  "editor",
  "broadcaster",
  "founder",
  "artist",
] as const;
export type AudienceRole = (typeof AUDIENCE_ROLES)[number];

export const AUDIENCE_ROLE_LABELS: Record<AudienceRole, string> = {
  everyone: "Everyone",
  follower: "Followers",
  subscriber: "Subscribers",
  vip: "VIPs",
  moderator: "Moderators",
  lead_moderator: "Lead moderators",
  editor: "Editors",
  broadcaster: "You (the broadcaster)",
  founder: "Founders",
  artist: "Artists",
};

/** The highest numbers and longest lists an audience takes; the builder's boxes stop at the same ones. */
export const AUDIENCE_LIMITS = { subMonths: 240, followDays: 3650, listedUsers: 100 } as const;

export const ListedUserSchema = z.object({
  id: z.string().regex(/^\d{1,20}$/),
  login: z.string().max(50),
});

export const AudienceSchema = z.object({
  roles: z.array(z.enum(AUDIENCE_ROLES)).min(1, "Pick who can use this. Everyone is fine too.").max(AUDIENCE_ROLES.length).default(["everyone"]),
  /** Subscribers only from this tier up ("1" = any tier). */
  minSubTier: z.enum(["1", "2", "3"]).default("1"),
  /** Subscribers only after this many months. 0 = any. */
  minSubMonths: z.number().int().min(0).max(AUDIENCE_LIMITS.subMonths).default(0),
  /** Followers only after following this many days. 0 = any. */
  minFollowDays: z.number().int().min(0).max(AUDIENCE_LIMITS.followDays).default(0),
  /** Always allowed, whatever the roles say. */
  allowUsers: z.array(ListedUserSchema).max(AUDIENCE_LIMITS.listedUsers).default([]),
  /** Never allowed, not even when a role matches. */
  blockUsers: z.array(ListedUserSchema).max(AUDIENCE_LIMITS.listedUsers).default([]),
  /** Messages from other channels in a shared chat session. Off: ignored. */
  allowSharedChat: z.boolean().default(false),
});
export type Audience = z.infer<typeof AudienceSchema>;

export const CooldownSchema = z.object({
  /** Seconds before anyone can use it again. */
  globalSeconds: z.number().int().min(0).max(86_400).default(0),
  /** Seconds before the same person can use it again. */
  userSeconds: z.number().int().min(0).max(86_400).default(0),
});
export type Cooldown = z.infer<typeof CooldownSchema>;

/** Whether the rule lets everyone in, so the engine can skip the check. */
export function isOpenAudience(audience: Audience): boolean {
  return audience.roles.includes("everyone") && audience.blockUsers.length === 0;
}
