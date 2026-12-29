import type { TwitchApi } from "@repo/twitch-api";
import { TtlCache } from "@repo/ttl-cache";
import type { AudienceLookups } from "@repo/workflows/audience/check";
import type { SubTier } from "@repo/workflows/events/types";

/**
 * Helix-backed answers for "Who can use this?", cached per channel and
 * viewer for 10 minutes: a busy chat repeats the same chatters, and follow
 * and sub state barely changes within a stream. Only rules that need them
 * (followers, follow age, sub tier 2+, editors) ever call these.
 */

const TTL_MS = 10 * 60_000;

function tier(raw: string | null): SubTier | null {
  if (raw === "3000") return "3";
  if (raw === "2000") return "2";
  return raw === "1000" ? "1" : null;
}

export function createAudienceLookups(twitch: (broadcasterId: string) => TwitchApi) {
  // Stored as epoch ms ("" = not following) and tier ("" = not subscribed): TtlCache keeps null as a miss.
  const follows = new TtlCache<string>({ ttlMs: TTL_MS, maxEntries: 50_000 });
  const tiers = new TtlCache<string>({ ttlMs: TTL_MS, maxEntries: 50_000 });
  // Twitch gives the whole list at once, so one per channel.
  const editors = new TtlCache<string[]>({ ttlMs: TTL_MS });

  return function lookupsFor(broadcasterId: string): AudienceLookups {
    const api = twitch(broadcasterId);
    return {
      async followedAt(userId) {
        const value = await follows.fetch(`${broadcasterId}:${userId}`, async () => {
          const info = await api.followers.getFollowInfo(userId);
          return info ? String(Date.parse(info.followed_at)) : "";
        });
        return value ? new Date(Number(value)) : null;
      },
      async subTier(userId) {
        const value = await tiers.fetch(`${broadcasterId}:${userId}`, async () => (await api.subscriptions.getViewerSubscriptionTier(userId)) ?? "");
        return tier(value || null);
      },
      isEditor: async (userId) => (await editors.fetch(broadcasterId, () => api.channels.getEditorIds()))?.includes(userId) ?? false,
    };
  };
}
