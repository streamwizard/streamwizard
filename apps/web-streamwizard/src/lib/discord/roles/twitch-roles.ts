import type { TwitchScope, TwitchScopeFeature } from "@repo/schemas/twitch-scopes";
import { ROLE_SCOPES } from "@repo/workflows/audience/scopes";
import type { DiscordRoleRule, RoleRuleReason } from "@repo/supabase/queries/discord/servers/role-rules";

/** Everything somebody can be on Twitch that a server can give a role for, in the order of the page. */
export const TWITCH_ROLE_SLOTS = ["follower", "subscriber", "vip", "moderator", "tier_1", "tier_2", "tier_3"] as const;
export type TwitchRoleSlot = (typeof TWITCH_ROLE_SLOTS)[number];

/** Somebody on Twitch, and what the streamer has to allow before we can see who that is. */
interface Who {
  /** Inside a sentence: "who your VIPs are". */
  who: string;
  /** Any one of these is enough. */
  scopes: readonly TwitchScope[];
  /** What to ask at Twitch when they have none of them. "base" is asked at every sign-in. */
  ask: TwitchScopeFeature | "base";
}

interface TwitchRole extends Who {
  reason: Exclude<RoleRuleReason, { kind: "reward" }>;
  label: string;
  hint: string;
}

const FOLLOWERS: Who = { who: "followers", scopes: ["moderator:read:followers"], ask: "base" };
const SUBS: Who = { who: "subs", scopes: ["channel:read:subscriptions"], ask: "base" };
const VIPS: Who = { who: "VIPs", scopes: ROLE_SCOPES.vip, ask: "alert_vips" };
const MODS: Who = { who: "mods", scopes: ROLE_SCOPES.moderator, ask: "alert_mods" };

export const TWITCH_ROLES: Record<TwitchRoleSlot, TwitchRole> = {
  follower: { ...FOLLOWERS, reason: { kind: "follower" }, label: "Followers", hint: "Everybody who follows your channel." },
  subscriber: { ...SUBS, reason: { kind: "subscriber", sub_tier: null }, label: "Subs", hint: "Every sub of any tier, gifted ones too." },
  vip: { ...VIPS, reason: { kind: "vip" }, label: "VIPs", hint: "The VIPs of your channel." },
  moderator: { ...MODS, reason: { kind: "moderator" }, label: "Mods", hint: "The mods of your Twitch chat." },
  tier_1: { ...SUBS, reason: { kind: "subscriber", sub_tier: "1000" }, label: "Tier 1 subs", hint: "Prime subs are tier 1 too." },
  tier_2: { ...SUBS, reason: { kind: "subscriber", sub_tier: "2000" }, label: "Tier 2 subs", hint: "Tier 2 only." },
  tier_3: { ...SUBS, reason: { kind: "subscriber", sub_tier: "3000" }, label: "Tier 3 subs", hint: "Tier 3 only." },
};

/** Whether we may see who that is. `granted`: null when we don't know what they allowed, which is at least "base". */
export const mayRead = (slot: TwitchRoleSlot, granted: readonly string[] | null): boolean => {
  const { scopes, ask } = TWITCH_ROLES[slot];
  return granted ? scopes.some((scope) => granted.includes(scope)) : ask === "base";
};

/** The rows that are folded away at first. */
export const TIER_SLOTS = ["tier_1", "tier_2", "tier_3"] as const satisfies readonly TwitchRoleSlot[];
export const MAIN_SLOTS = ["follower", "subscriber", "vip", "moderator"] as const satisfies readonly TwitchRoleSlot[];

const tierOf = (reason: TwitchRole["reason"]) => (reason.kind === "subscriber" ? reason.sub_tier : null);

/** The rule of a server for one row, or undefined when it has none. */
export const ruleOfSlot = (rules: readonly DiscordRoleRule[], slot: TwitchRoleSlot): DiscordRoleRule | undefined => {
  const { reason } = TWITCH_ROLES[slot];
  return rules.find((rule) => rule.kind === reason.kind && rule.sub_tier === tierOf(reason));
};

/** One value for each row. */
export const bySlot = <T>(read: (slot: TwitchRoleSlot) => T): Record<TwitchRoleSlot, T> => ({
  follower: read("follower"),
  subscriber: read("subscriber"),
  vip: read("vip"),
  moderator: read("moderator"),
  tier_1: read("tier_1"),
  tier_2: read("tier_2"),
  tier_3: read("tier_3"),
});
