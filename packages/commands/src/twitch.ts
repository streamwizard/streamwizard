import { TtlCache } from "@repo/ttl-cache";
import type { TwitchApi } from "@repo/twitch-api";
import type { AudienceLookups } from "@repo/workflows/audience/check";
import type { SubTier } from "@repo/workflows/events/types";

/**
 * What commands ask Twitch, kept for a while: a chat asks the same things
 * about the same people over and over. Everything here throws when Twitch
 * doesn't answer. That is never a "no".
 */

const SECOND = 1000;
/** Who follows, subscribes or moderates hardly changes during a stream. */
const PEOPLE_MS = 10 * 60 * SECOND;
/** Whether the channel is live. */
const STREAM_MS = 30 * SECOND;
const MANY = 50_000;

const TIERS: Record<string, SubTier> = { "1000": "1", "2000": "2", "3000": "3" };

export type TwitchFacts = AudienceLookups & {
  isVip(userId: string): Promise<boolean>;
  isModerator(userId: string): Promise<boolean>;
  isLive(): Promise<boolean>;
};

export function createTwitchFacts(twitch: (broadcasterId: string) => TwitchApi, now?: () => number) {
  const people = { ttlMs: PEOPLE_MS, maxEntries: MANY, now };
  const follows = new TtlCache<Date>(people);
  const tiers = new TtlCache<SubTier>(people);
  const vips = new TtlCache<boolean>(people);
  const moderators = new TtlCache<boolean>(people);
  // The whole list of a channel at once.
  const editors = new TtlCache<string[]>({ ttlMs: PEOPLE_MS, now });
  const live = new TtlCache<boolean>({ ttlMs: STREAM_MS, now });

  return function factsFor(broadcasterId: string): TwitchFacts {
    const api = twitch(broadcasterId);
    const key = (userId: string) => `${broadcasterId}:${userId}`;
    return {
      followedAt: (userId) =>
        follows.fetch(key(userId), async () => {
          const follow = await api.followers.getFollowInfo(userId);
          return follow && new Date(follow.followed_at);
        }),
      subTier: (userId) =>
        tiers.fetch(key(userId), async () => TIERS[(await api.subscriptions.getViewerSubscriptionTier(userId)) ?? ""] ?? null),
      isVip: async (userId) => (await vips.fetch(key(userId), async () => (await api.moderation.getVipsAmong([userId])).length > 0)) === true,
      isModerator: async (userId) =>
        (await moderators.fetch(key(userId), async () => (await api.moderation.getModeratorsAmong([userId])).length > 0)) === true,
      isEditor: async (userId) => (await editors.fetch(broadcasterId, () => api.channels.getEditorIds()))?.includes(userId) ?? false,
      isLive: async () => (await live.fetch(broadcasterId, async () => Boolean(await api.streams.getStreamWithAppToken(broadcasterId)))) === true,
    };
  };
}
