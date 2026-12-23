import { queryActiveIngestSignals, type ActiveIngestSignal } from "@repo/metrics";

/** The streams coming in right now. Null when InfluxDB couldn't say, which is not "nobody is live". */
export async function readActiveSignals(): Promise<ActiveIngestSignal[] | null> {
  try {
    return await queryActiveIngestSignals();
  } catch (error) {
    console.warn("[ingest active signals]", error);
    return null;
  }
}
