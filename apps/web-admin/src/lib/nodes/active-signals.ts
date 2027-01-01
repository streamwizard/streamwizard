import { queryActiveIngestSignals, type ActiveIngestSignal } from "@repo/metrics";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { isGuid } from "@repo/schemas/ids";
import { getEndedIngestSessionIds, getNodesOfOpenIngestSessions } from "@repo/supabase/queries/ingest/node-sessions";

/** A stream coming in, and the node it is on. The samples don't say which node, the open sessions do. */
export interface LocatedIngestSignal extends ActiveIngestSignal {
  /** Null when no open session says it, or when those couldn't be read. */
  nodeId: string | null;
}

/** InfluxDB gives the samples of the last 2 minutes, so also those of a stream that just stopped. */
async function endedSessions(sessionIds: string[]): Promise<Set<string>> {
  const ids = sessionIds.filter(isGuid);
  if (ids.length === 0) return new Set();
  return getEndedIngestSessionIds(supabaseAdmin, ids).catch((error: unknown) => {
    console.warn("[ended ingest sessions]", error);
    return new Set<string>();
  });
}

/** The streams coming in right now. Null when InfluxDB couldn't say, which is not "nobody is live". */
export async function readActiveSignals(): Promise<LocatedIngestSignal[] | null> {
  try {
    const signals = await queryActiveIngestSignals();
    if (signals.length === 0) return [];
    const nodes = await getNodesOfOpenIngestSessions(supabaseAdmin).catch((error: unknown) => {
      console.warn("[ingest session nodes]", error);
      return new Map<string, string>();
    });
    const located = signals.map((signal) => ({ ...signal, nodeId: nodes.get(signal.sessionId) ?? null }));
    const ended = await endedSessions(located.flatMap(({ nodeId, sessionId }) => (nodeId === null ? [sessionId] : [])));
    return located.filter(({ sessionId }) => !ended.has(sessionId));
  } catch (error) {
    console.warn("[ingest active signals]", error);
    return null;
  }
}
