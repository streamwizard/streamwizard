import { queryActiveIngestSignals, type ActiveIngestSignal } from "@repo/metrics";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getNodesOfOpenIngestSessions } from "@repo/supabase/queries/ingest/node-sessions";

/** A stream coming in, and the node it is on. The samples don't say which node, the open sessions do. */
export interface LocatedIngestSignal extends ActiveIngestSignal {
  /** Null when no open session says it, or when those couldn't be read. */
  nodeId: string | null;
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
    return signals.map((signal) => ({ ...signal, nodeId: nodes.get(signal.sessionId) ?? null }));
  } catch (error) {
    console.warn("[ingest active signals]", error);
    return null;
  }
}
