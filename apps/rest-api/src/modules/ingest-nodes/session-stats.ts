import { supabase } from "@repo/supabase";
import { getIngestSessionOwnersForNode, insertIngestSessionStatsBatch } from "@repo/supabase/queries/ingest/ingest";
import type { IngestSessionStatsRow } from "@/modules/ingest-nodes/schemas";

// How many session ids go into one owner lookup (they travel in the URL).
const OWNER_LOOKUP_CHUNK = 200;
// One stored row per session per 10 s (SW-545). Nodes sample about every
// second and nothing reads this table at that resolution: live stats go
// through ws-server, charts read InfluxDB.
const STATS_ROW_MS = 10_000;

type StatsSample = IngestSessionStatsRow & { user_id: string };
type StatsField = Exclude<keyof IngestSessionStatsRow, "session_id" | "protocol" | "recorded_at">;

/**
 * Folds each session's samples into one row per 10 s. A group starts at a
 * sample and takes the ones less than 10 s after it, so a 30 s batch gives 3
 * rows however its start lines up with the clock. Rates are averaged, RTT is
 * the worst one, packet counts per sample are summed, and the running totals
 * and recorded_at come from the newest sample.
 */
function foldStats(samples: StatsSample[]): StatsSample[] {
  const sorted = samples
    .map((sample) => ({ sample, at: Date.parse(sample.recorded_at) }))
    .sort((a, b) => a.sample.session_id.localeCompare(b.sample.session_id) || a.at - b.at);

  const groups: { startedAt: number; samples: StatsSample[] }[] = [];
  for (const { sample, at } of sorted) {
    const group = groups.at(-1);
    if (group && group.samples[0]?.session_id === sample.session_id && at - group.startedAt < STATS_ROW_MS) {
      group.samples.push(sample);
    } else {
      groups.push({ startedAt: at, samples: [sample] });
    }
  }
  return groups.map((group) => foldGroup(group.samples));
}

/** One row for a group of samples, oldest first. A field no sample has stays null. */
function foldGroup(group: StatsSample[]): StatsSample {
  const values = (field: StatsField) => group.map((s) => s[field]).filter((v) => typeof v === "number");
  const sum = (field: StatsField) => {
    const xs = values(field);
    return xs.length > 0 ? xs.reduce((a, b) => a + b, 0) : null;
  };
  const mean = (field: StatsField) => {
    const total = sum(field);
    return total === null ? null : total / values(field).length;
  };
  const newest = (field: StatsField) => values(field).at(-1) ?? null;

  const kbps = mean("kbps");
  const rtt = values("rtt_ms");
  return {
    ...(group.at(-1) as StatsSample),
    kbps: kbps === null ? null : Math.round(kbps),
    mbps_recv_rate: mean("mbps_recv_rate"),
    mbps_bandwidth: mean("mbps_bandwidth"),
    rtt_ms: rtt.length > 0 ? Math.max(...rtt) : null,
    pkt_recv_loss: sum("pkt_recv_loss"),
    pkt_recv_drop: sum("pkt_recv_drop"),
    pkt_recv_retrans: sum("pkt_recv_retrans"),
    pkt_recv_loss_total: newest("pkt_recv_loss_total"),
    byte_recv_total: newest("byte_recv_total"),
  };
}

/**
 * POST /api/ingest-nodes/session-stats (every ~30s per node). Returns how
 * many rows were stored (one per session per 10 s, not one per sample), or
 * null when the insert failed.
 *
 * user_id comes from each row's session, never from the node. Rows for a
 * session that is unknown or belongs to another node are dropped. Rows for a
 * session that already ended are kept: the last batch usually lands after
 * the session's /end.
 */
export async function storeSessionStats(nodeId: string, statsRows: IngestSessionStatsRow[]): Promise<number | null> {
  const ids = [...new Set(statsRows.map((r) => r.session_id))];
  const owners = new Map<string, string>();
  for (let i = 0; i < ids.length; i += OWNER_LOOKUP_CHUNK) {
    const chunk = await getIngestSessionOwnersForNode(supabase, ids.slice(i, i + OWNER_LOOKUP_CHUNK), nodeId);
    for (const [id, userId] of chunk) owners.set(id, userId);
  }

  const rows = foldStats(
    statsRows.flatMap((r) => {
      const userId = owners.get(r.session_id);
      return userId ? [{ ...r, user_id: userId }] : [];
    }),
  );
  if (rows.length > 0) {
    const { error } = await insertIngestSessionStatsBatch(supabase, rows);
    if (error) return null;
  }
  return rows.length;
}
