import { aggregateCredits, type CreditsEventRow } from "@repo/schemas/widgets/credits";
import { missingTwitchScopes } from "@repo/schemas/twitch-scopes";
import { supabase } from "@repo/supabase";
import { getLastViewerSample, getLatestStreamForBroadcaster } from "@repo/supabase/queries/stream/analytics";
import { selectCreditsEventRows, selectCreditsStream, selectStreamPeakViewers } from "@repo/supabase/queries/stream/credits";
import { getTwitchLinkByUserId } from "@repo/supabase/queries/users/user";

// How a stream went, from what we saved while it was live. Counted the way the
// end credits and the stream page do it, so the numbers are the same everywhere.
// Null is "we don't know", never 0.

interface Part {
  startedAt: string | null;
  events: CreditsEventRow[];
  peakViewers: number | null;
  title: string | null;
  game: string | null;
  lengthSeconds: number | null;
}

export interface StreamNumbers {
  startedAt: string | null;
  title: string | null;
  game: string | null;
  /** All parts together, without the time in between. */
  lengthSeconds: number | null;
  peakViewers: number | null;
  newFollowers: number | null;
  /** New subs and the ones that were gifted. Not the resubs. */
  newSubs: number | null;
}

const creditsOf = (events: CreditsEventRow[], broadcasterId: string, startedAt: string | null) =>
  aggregateCredits(events, { stream_id: "", broadcaster_id: broadcasterId, is_live: false, started_at: startedAt, peak_viewers: null });

/** The events viewers cause, as opposed to the ones about the stream itself. */
const isFromViewer = (event: CreditsEventRow) => event.event_type !== "stream.offline";

type LatestStream = Awaited<ReturnType<typeof getLatestStreamForBroadcaster>>;

/** The end is on the live row until the next stream starts. After that, the last thing we saw of a part is as close as we get. */
function lengthOf(startedAt: string | null, endedAt: string | null, seen: (number | null)[]): number | null {
  if (startedAt && endedAt) return Math.max(0, Math.floor((Date.parse(endedAt) - Date.parse(startedAt)) / 1000));
  const known = seen.filter((seconds) => seconds !== null);
  return known.length > 0 ? Math.max(...known) : null;
}

async function readPart(broadcasterId: string, streamId: string, latest: LatestStream): Promise<Part> {
  const [stream, events, peakViewers, lastSample] = await Promise.all([
    selectCreditsStream(supabase, broadcasterId, streamId),
    selectCreditsEventRows(supabase, streamId, broadcasterId),
    selectStreamPeakViewers(supabase, streamId),
    getLastViewerSample(supabase, streamId),
  ]);
  const liveRow = latest?.stream_id === streamId ? latest : null;
  const startedAt = stream?.started_at ?? liveRow?.stream_started_at ?? null;
  return {
    startedAt,
    events,
    peakViewers,
    title: lastSample?.title ?? liveRow?.title ?? null,
    game: lastSample?.game_name ?? liveRow?.category_name ?? null,
    lengthSeconds: lengthOf(startedAt, liveRow?.stream_ended_at ?? null, [
      creditsOf(events, broadcasterId, startedAt).duration_seconds,
      lastSample?.offset_seconds ?? null,
    ]),
  };
}

/**
 * `streamIds` are the parts of one stream, first one first: a stream that
 * dropped and came back gets a new id at Twitch.
 */
export async function readStreamNumbers(
  { broadcasterId, userId, hasSubs }: { broadcasterId: string; userId: string; /** Affiliates and partners. */ hasSubs: boolean },
  streamIds: readonly string[],
): Promise<StreamNumbers> {
  const [link, latest] = await Promise.all([
    getTwitchLinkByUserId(supabase, userId),
    getLatestStreamForBroadcaster(supabase, broadcasterId),
  ]);
  const notAllowed = missingTwitchScopes(link?.twitch_scopes, "base");
  const parts = await Promise.all(streamIds.map((streamId) => readPart(broadcasterId, streamId, latest)));

  const events = parts.flatMap((part) => part.events);
  // Not one event of a viewer can be a quiet stream, but also a stream Twitch
  // told us nothing about.
  const heard = events.some(isFromViewer);
  // All parts at once: somebody who follows, unfollows and follows again counts once.
  const { counts } = creditsOf(events, broadcasterId, null);
  const newSubs = counts.subs + counts.gift_subs;

  const lengths = parts.map((part) => part.lengthSeconds).filter((seconds) => seconds !== null);
  const peaks = parts.map((part) => part.peakViewers).filter((viewers) => viewers !== null);
  return {
    startedAt: parts[0]?.startedAt ?? null,
    title: parts.at(-1)?.title ?? null,
    game: parts.at(-1)?.game ?? null,
    // One part we know nothing about makes the sum too short.
    lengthSeconds: lengths.length === parts.length ? lengths.reduce((sum, seconds) => sum + seconds, 0) : null,
    peakViewers: peaks.length > 0 ? Math.max(...peaks) : null,
    newFollowers: heard && !notAllowed.includes("moderator:read:followers") ? counts.followers : null,
    newSubs: heard && !notAllowed.includes("channel:read:subscriptions") && (hasSubs || newSubs > 0) ? newSubs : null,
  };
}
