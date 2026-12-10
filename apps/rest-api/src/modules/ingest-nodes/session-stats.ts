import { supabase } from "@repo/supabase";
import { getIngestSessionOwnersForNode, insertIngestSessionStatsBatch } from "@repo/supabase/queries/ingest/ingest";
import type { IngestSessionStatsRow } from "@/modules/ingest-nodes/schemas";

// How many session ids go into one owner lookup (they travel in the URL).
const OWNER_LOOKUP_CHUNK = 200;
// One stored row per session per 10 s (SW-545). Nodes sample every second
// and nothing reads the table at that resolution. ingest-control also writes
// the 1 s samples to InfluxDB; the Rust ingest's direct mode doesn't, so
// there 10 s is all that is kept (user decision, 2026-12-08).
const STATS_BUCKET_MS = 10_000;

type StatsSample = IngestSessionStatsRow & { user_id: string };

const numbers = (group: StatsSample[], key: keyof StatsSample) =>
  group.map((r) => r[key]).filter((v): v is number => typeof v === "number");
const total = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) : null);
const mean = (xs: number[]) => (xs.length ? total(xs)! / xs.length : null);

/**
 * Folds each session's samples into one row per 10 s: a group starts at a
 * sample and takes the ones less than 10 s after it, so a 30 s batch gives 3
 * rows however its start lines up with the clock. Rates averaged, RTT the
 * worst, per-sample packet counts summed, running totals and recorded_at from
 * the newest sample.
 */
export function downsampleStats(samples: StatsSample[]): StatsSample[] {
  const sorted = [...samples].sort(
    (a, b) => a.session_id.localeCompare(b.session_id) || Date.parse(a.recorded_at) - Date.parse(b.recorded_at),
  );
  const groups: StatsSample[][] = [];
  let groupStart = 0;
  for (const s of sorted) {
    const at = Date.parse(s.recorded_at);
    const group = groups.at(-1);
    if (group && group[0]!.session_id === s.session_id && at - groupStart < STATS_BUCKET_MS) group.push(s);
    else {
      groups.push([s]);
      groupStart = at;
    }
  }
  return groups.map((group) => {
    const kbps = mean(numbers(group, "kbps"));
    const rtt = numbers(group, "rtt_ms");
    return {
      ...group.at(-1)!,
      kbps: kbps === null ? null : Math.round(kbps),
      mbps_recv_rate: mean(numbers(group, "mbps_recv_rate")),
      mbps_bandwidth: mean(numbers(group, "mbps_bandwidth")),
      rtt_ms: rtt.length ? Math.max(...rtt) : null,
      pkt_recv_loss: total(numbers(group, "pkt_recv_loss")),
      pkt_recv_drop: total(numbers(group, "pkt_recv_drop")),
      pkt_recv_retrans: total(numbers(group, "pkt_recv_retrans")),
      pkt_recv_loss_total: numbers(group, "pkt_recv_loss_total").at(-1) ?? null,
      byte_recv_total: numbers(group, "byte_recv_total").at(-1) ?? null,
    };
  });
}

/**
 * POST /api/ingest-nodes/session-stats (every ~30s per node). Returns how
 * many rows were stored (after downsampleStats), or null when the insert
 * failed.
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

  const rows = downsampleStats(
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
