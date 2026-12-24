import type { ChannelPointsCustomRewardRedemptionAddEvent } from "@repo/schemas/eventsub/channel-points";
import { supabase } from "@repo/supabase";
import { redeemRewardRole } from "@repo/supabase/queries/discord/servers/role-grants";
import { type DiscordRoleRule, listActiveRewardRules } from "@repo/supabase/queries/discord/servers/role-rules";
import { resolveBroadcasterUserId } from "@repo/supabase/queries/users/broadcaster-user";
import { TtlCache } from "@repo/ttl-cache";

// Channel point rewards that give a role in the streamer's Discord servers.
// This only asks for the role: rest-api gives it, once the viewer has linked
// their Discord account and is in the server.

/**
 * How long a channel's rules are remembered, also that it has none. Rewards can
 * be redeemed many times a second. A rule the streamer just made has to wait
 * for it, so not longer.
 */
const RULES_MS = 15_000;
/** Twitch sends a redemption once and the viewer paid for it, so the database gets some time to come back. */
const RETRY_DELAYS_MS = [1_000, 5_000, 30_000];

const rulesOfChannel = new TtlCache<DiscordRoleRule[]>({ ttlMs: RULES_MS });

async function readRules(broadcasterId: string): Promise<DiscordRoleRule[]> {
  const userId = await resolveBroadcasterUserId(supabase, broadcasterId);
  return userId ? listActiveRewardRules(supabase, userId) : [];
}

/** The rule was deleted after we read it, so there is no role to give any more. */
const isRuleGone = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === "P0002";

/** Safe to repeat: a redemption that was counted already isn't counted again. */
async function redeem(rule: DiscordRoleRule, redemptionId: string, twitchUserId: string): Promise<void> {
  try {
    await redeemRewardRole(supabase, { redemptionId, rule, twitchUserId });
  } catch (error) {
    if (!isRuleGone(error)) throw error;
  }
}

async function withRetries<T>(work: () => Promise<T>, delays: readonly number[]): Promise<T> {
  for (const delay of delays) {
    try {
      return await work();
    } catch {
      await Bun.sleep(delay);
    }
  }
  return work();
}

/**
 * Asks for the role in every server that has a rule for the redeemed reward.
 * Throws when one of them couldn't be saved, after trying them all.
 */
export async function redeemRewardRoles(
  event: ChannelPointsCustomRewardRedemptionAddEvent,
  delays: readonly number[] = RETRY_DELAYS_MS,
): Promise<void> {
  if (event.status === "canceled") return;
  const { broadcaster_user_id: broadcasterId, user_id: twitchUserId, id: redemptionId, reward } = event;

  const rules = await withRetries(() => rulesOfChannel.fetch(broadcasterId, () => readRules(broadcasterId)), delays);
  const saved = await Promise.allSettled(
    (rules ?? [])
      .filter((rule) => rule.reward_id === reward.id)
      .map((rule) => withRetries(() => redeem(rule, redemptionId, twitchUserId), delays)),
  );
  const failed = saved.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

/** For tests. */
export const forgetRewardRules = (): void => rulesOfChannel.clear();
