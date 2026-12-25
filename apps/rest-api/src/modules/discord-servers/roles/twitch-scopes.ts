import type { TwitchScope } from "@repo/schemas/twitch-scopes";
import { ROLE_RULE_KINDS, type RoleRuleKind } from "@repo/supabase/queries/discord/servers/role-rules";

/** The Twitch permission behind each kind of rule. With more than one: any of them is enough. */
const SCOPES: Record<RoleRuleKind, readonly TwitchScope[]> = {
  follower: ["moderator:read:followers"],
  subscriber: ["channel:read:subscriptions"],
  vip: ["channel:read:vips", "channel:manage:vips"],
  moderator: ["moderation:read", "channel:manage:moderators"],
  reward: ["channel:read:redemptions", "channel:manage:redemptions"],
};

const isKind = (kind: string): kind is RoleRuleKind => (ROLE_RULE_KINDS as readonly string[]).includes(kind);

/**
 * Whether the streamer lets us read this kind from Twitch. Null when that isn't
 * known yet: ask nothing then. Without its permission Twitch answers a question
 * about a follower with an empty list, which looks like "doesn't follow".
 */
export function isGranted(kind: string, scopes: readonly string[] | null): boolean | null {
  if (!isKind(kind)) throw new Error(`Unknown kind of role rule: ${kind}`);
  return scopes && SCOPES[kind].some((scope) => scopes.includes(scope));
}
