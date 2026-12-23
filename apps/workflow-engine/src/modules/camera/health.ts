import type { IngestStatsPayload } from "@repo/schemas/streamwizard-events";

/**
 * What the live stats say about one camera. Pure: time is passed in.
 *
 * Proof, not silence: a camera only counts as gone when the ingest says so (a
 * sample without video, or the end of its session, see session-end.ts). No
 * samples at all means we can't see it (ws-server or the engine restarted),
 * which changes nothing.
 */

/** What we use of one `streamwizard.ingest_stats`. `feed_state` is only there for the newer ingest. */
export type CameraSample = Pick<IngestStatsPayload, "session_id" | "stream_key_id" | "label" | "kbps"> & { feed_state?: unknown };

/** Whether video comes in, or null when this sample doesn't say (a session that just opened). */
export function hasVideo(sample: Pick<CameraSample, "kbps" | "feed_state">): boolean | null {
  if (sample.feed_state === "down") return false;
  if (sample.kbps === undefined) return typeof sample.feed_state === "string" ? true : null;
  return sample.kbps > 0;
}

export type BitrateSample = { at: number; kbps: number };

/**
 * The average bitrate over the last `seconds`, or null while there isn't that
 * much yet: a camera that just started, or a gap in the samples. An average,
 * so one good or bad second in between doesn't decide it.
 */
export function averageKbps(samples: readonly BitrateSample[], seconds: number, now: number): number | null {
  const from = now - seconds * 1000;
  const oldest = samples[0];
  if (!oldest || oldest.at > from) return null;
  const recent = samples.filter((sample) => sample.at > from);
  // One sample a second; with half of them missing the average says little.
  if (recent.length < seconds / 2) return null;
  return recent.reduce((sum, sample) => sum + sample.kbps, 0) / recent.length;
}
