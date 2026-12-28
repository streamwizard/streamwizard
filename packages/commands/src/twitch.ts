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
/** The title, the game and whether the channel is live. */
const CHANNEL_MS = 30 * SECOND;
const MANY = 50_000;

const TIERS: Record<string, SubTier> = { "1000": "1", "2000": "2", "3000": "3" };

export type ChannelFacts = { name: string; title: string; game: string };

export type TwitchFacts = AudienceLookups & {
  isVip(userId: string): Promise<boolean>;
  isModerator(userId: string): Promise<boolean>;
  /** When somebody made their Twitch account. Null for one that is gone. */
  accountMadeAt(userId: string): Promise<Date | null>;
  /** When the stream started, or null while the channel is offline. */
  liveSince(): Promise<Date | null>;
  channel(): Promise<ChannelFacts>;
  /** The bot changed the title or the game itself. */
  forgetChannel(): void;
};

export function createTwitchFacts(twitch: (broadcasterId: string) => TwitchApi, now?: () => number) {
  const people = { ttlMs: PEOPLE_MS, maxEntries: MANY, now };
  const follows = new TtlCache<Date>(people);
  const tiers = new TtlCache<SubTier>(people);
  const vips = new TtlCache<boolean>(people);
  const moderators = new TtlCache<boolean>(people);
  // The whole list of a channel at once.
  const editors = new TtlCache<string[]>({ ttlMs: PEOPLE_MS, now });
  const accounts = new TtlCache<Date>(people);
  const streams = new TtlCache<Date>({ ttlMs: CHANNEL_MS, now });
  const channels = new TtlCache<ChannelFacts>({ ttlMs: CHANNEL_MS, now });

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
      accountMadeAt: (userId) =>
        accounts.fetch(userId, async () => {
          const user = await api.search.lookupUser(userId);
          return user ? new Date(user.created_at) : null;
        }),
      liveSince: () =>
        streams.fetch(broadcasterId, async () => {
          const stream = await api.streams.getStreamWithAppToken(broadcasterId);
          return stream ? new Date(stream.started_at) : null;
        }),
      async channel() {
        const facts = await channels.fetch(broadcasterId, async () => {
          const info = await api.channels.getChannelInformation(broadcasterId);
          return info ? { name: info.broadcaster_name, title: info.title, game: info.game_name } : null;
        });
        if (!facts) throw new Error("Twitch doesn't know this channel");
        return facts;
      },
      forgetChannel: () => channels.delete(broadcasterId),
    };
  };
}
