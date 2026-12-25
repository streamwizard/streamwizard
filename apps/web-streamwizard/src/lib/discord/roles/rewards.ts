import "server-only";

import { reportError } from "@repo/sentry";
import { isHttpClientError } from "@repo/sentry/safe-error";
import { missingTwitchScopes } from "@repo/schemas/twitch-scopes";
import { isNoTwitchLink } from "@repo/supabase/queries/twitch/tokens";
import { TwitchApi } from "@repo/twitch-api";

export interface ChannelReward {
  id: string;
  title: string;
}

/** The channel's point rewards, or why there is no list. */
export type ChannelRewards =
  | { status: "ready"; rewards: ChannelReward[] }
  /** We may not read them, or Twitch no longer takes the login. Connecting Twitch again helps. */
  | { status: "needs_twitch" }
  /** Twitch has no channel points on this channel. */
  | { status: "not_affiliate" }
  /** No answer, which says nothing about the rewards. */
  | { status: "not_answering" };

/** Why there is no list, as a sentence with what to do. */
export const REWARDS_UNREAD: Record<Exclude<ChannelRewards["status"], "ready">, string> = {
  needs_twitch: "Twitch doesn't let us read your channel point rewards right now. Connect Twitch again, then pick a reward.",
  not_affiliate: "Channel points come with Twitch Affiliate, so there are no rewards to pick from yet.",
  not_answering: "Twitch didn't answer, so we can't see your rewards right now. Try again in a minute.",
};

/** Never throws. `scopes`: null when we don't know yet what they allowed, then Twitch says it. */
export async function loadChannelRewards(broadcasterId: string, scopes: readonly string[] | null): Promise<ChannelRewards> {
  if (missingTwitchScopes(scopes, "base").includes("channel:read:redemptions")) return { status: "needs_twitch" };
  try {
    const rewards = await new TwitchApi(broadcasterId).channels.getCustomRewards();
    return { status: "ready", rewards: rewards.map(({ id, title }) => ({ id, title })) };
  } catch (error) {
    const status = isHttpClientError(error) ? error.response?.status : undefined;
    if (status === 401 || isNoTwitchLink(error)) return { status: "needs_twitch" };
    if (status === 403) return { status: "not_affiliate" };
    reportError(error, "discord.roles.rewards");
    return { status: "not_answering" };
  }
}
