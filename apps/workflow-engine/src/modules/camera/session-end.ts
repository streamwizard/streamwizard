/**
 * When a session ended, for a camera we hear nothing of (epoch ms), or null
 * while it may still be on.
 *
 * An ingest node that crashes ends no sessions; those stay open for an hour.
 * But a node reports each session in two ways: live to ws-server, and about
 * every half minute to rest-api, which stores it. When the live samples stopped
 * (the reason we ask) and nothing new is stored either, the camera is gone.
 */

/** Stored stats run up to a minute behind, and a deploy of rest-api can hold them up a little longer. */
export const STORED_STATS_LATE_MS = 2 * 60_000;

export type SessionEndDeps = {
  /** The session's `ended_at`, or null while it's open or unknown. */
  endedAt(sessionId: string): Promise<string | null>;
  /** When the newest stored stats of the session were measured, or null when there are none. */
  lastStatsAt(sessionId: string): Promise<string | null>;
  now?(): number;
};

export function createSessionEndLookup(deps: SessionEndDeps) {
  const now = deps.now ?? Date.now;
  return async (sessionId: string): Promise<number | null> => {
    const endedAt = await deps.endedAt(sessionId);
    if (endedAt) return Date.parse(endedAt);
    // Without any stored stats there's nothing to go by.
    const lastStatsAt = await deps.lastStatsAt(sessionId);
    if (!lastStatsAt) return null;
    const last = Date.parse(lastStatsAt);
    return now() - last > STORED_STATS_LATE_MS ? last : null;
  };
}
