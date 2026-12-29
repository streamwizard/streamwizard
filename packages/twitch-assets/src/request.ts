import { resolveBadges, resolveCheermotes, resolveUsers } from "./assets";
import { liveCredits } from "./credits";
import { liveLabels } from "./labels";
import { liveQueue } from "./queue";
import { liveAdSchedule, liveGoals, livePoll, livePrediction, liveStream } from "./live";
import { isThirdPartyProvider, resolveChannelEmotes, resolveThirdPartyEmotes } from "./third-party-emotes";

/**
 * The lookups web-overlay's `/api/twitch/[resource]` and web-streamwizard's
 * `/api/twitch/assets/[resource]` have in common. Each route checks who is
 * asking and adds its own resources; what a shared one answers is decided here.
 */

/** The server-side TTLs are 1h to 1d; this only smooths repeat calls within one page load. */
export const ASSET_CACHE_CONTROL = "private, max-age=60";
/** Live numbers are never cached; see ./live. */
export const LIVE_CACHE_CONTROL = "no-store";
/** Credits for a finished stream: the roll-up can't change any more. */
const ENDED_CREDITS_CACHE_CONTROL = "private, max-age=300";

const MAX_USER_IDS = 100;
const TWITCH_ID = /^\d+$/;

const SHARED_RESOURCES = [
  "badges",
  "cheermotes",
  "emotes",
  "users",
  "stream",
  "goals",
  "poll",
  "prediction",
  "ads",
  "credits",
  "labels",
  "queue",
] as const;
export type SharedResource = (typeof SHARED_RESOURCES)[number];

export type ResourceAnswer = { data: object; cacheControl: string } | { error: string; status: number };

export interface ResourceOptions {
  /** Limits on `users`, the one resource that takes ids from the caller. Asked only for a valid request. */
  usersLimit?: {
    isLimited: () => boolean;
    /** False: answer with the users already cached and leave Helix alone. */
    allowFetch: () => boolean;
  };
}

export function isSharedResource(value: string): value is SharedResource {
  return (SHARED_RESOURCES as readonly string[]).includes(value);
}

const asset = (data: object): ResourceAnswer => ({ data, cacheControl: ASSET_CACHE_CONTROL });
const live = (data: object): ResourceAnswer => ({ data, cacheControl: LIVE_CACHE_CONTROL });
const refuse = (error: string, status = 400): ResourceAnswer => ({ error, status });

/** `broadcasterId` comes from the caller's credential, never from the request. */
export async function answerSharedResource(
  resource: SharedResource,
  broadcasterId: string,
  params: URLSearchParams,
  { usersLimit }: ResourceOptions = {},
): Promise<ResourceAnswer> {
  switch (resource) {
    case "badges":
      return asset({ badges: await resolveBadges(broadcasterId) });

    case "cheermotes":
      return asset({ cheermotes: await resolveCheermotes(broadcasterId) });

    case "emotes": {
      const provider = params.get("provider")?.trim() ?? "";
      // The channel's own Twitch emotes, for the emote widget's event bursts.
      if (provider === "twitch") return asset({ emotes: await resolveChannelEmotes(broadcasterId) });
      if (!isThirdPartyProvider(provider)) return refuse("Unknown provider");
      return asset({ emotes: await resolveThirdPartyEmotes(provider, broadcasterId) });
    }

    case "users": {
      // A chat widget resolves arbitrary chatters, which is public data.
      // Bounded and validated so it can't be used as a bulk scraper.
      const ids = (params.get("ids") ?? "").split(",").map((id) => id.trim()).filter(Boolean);
      if (ids.length === 0) return refuse("Missing ids");
      if (ids.length > MAX_USER_IDS) return refuse(`At most ${MAX_USER_IDS} ids per request`);
      if (!ids.every((id) => TWITCH_ID.test(id))) return refuse("Ids must be numeric Twitch user ids");
      if (usersLimit?.isLimited()) return refuse("Rate limited", 429);
      return asset({ users: await resolveUsers(ids, { allowFetch: usersLimit?.allowFetch }) });
    }

    case "stream":
      return live({ stream: await liveStream(broadcasterId) });

    case "goals":
      return live(await liveGoals(broadcasterId));

    case "poll":
      return live(await livePoll(broadcasterId));

    case "prediction":
      return live(await livePrediction(broadcasterId));

    case "ads":
      return live(await liveAdSchedule(broadcasterId));

    case "credits": {
      // `stream` picks one of the broadcaster's own streams; the query is
      // scoped by broadcaster underneath, so a stranger's id comes back 404.
      const streamId = params.get("stream")?.trim() || undefined;
      if (streamId && !TWITCH_ID.test(streamId)) return refuse("Stream must be a numeric stream id");
      const data = await liveCredits(broadcasterId, { streamId, avatars: params.get("avatars") === "1" });
      if (streamId && data.missing.stream) return refuse("Stream not found", 404);
      return { data, cacheControl: data.is_live ? LIVE_CACHE_CONTROL : ENDED_CREDITS_CACHE_CONTROL };
    }

    case "labels":
      return live(await liveLabels(broadcasterId));

    case "queue":
      return live(await liveQueue(broadcasterId));
  }
}
