import { NODE_SILENT_AFTER_MS } from "@repo/alerting/thresholds";
import { queryLastWriteByTag, queryNodesReportingHealth } from "@repo/metrics";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listNodeRegistryRows } from "@repo/supabase/queries/obs-nodes/nodes";
import { listIngestNodeRegistryRows } from "@repo/supabase/queries/ingest/nodes";
import { fetchNodeHealth } from "@/lib/nodes/node-health";

// Fleet overview for the /ingest and /obs dashboards: every REGISTERED node
// (the registry is the source of truth, not Influx) with a live /health probe
// and its last metric write. Same health URLs the alert engine probes —
// OBS nodes expose /health on api_url, ingest boxes on :8090 over the tailnet.
// An ingest node that sends its health itself has no such port. It is healthy
// while its reports come in, by the same limit as the alert ingest.node_silent.

/** Shorter than the engine's 10s: a page render blocks on the slowest probe. */
const FLEET_PROBE_TIMEOUT_MS = 4_000;

export interface FleetNode {
  id: string;
  name: string;
  /** Reachable address — tailnet IP for ingest, api host for OBS. Far more
   *  useful in the UI than the registry UUID. */
  address: string | null;
  /** Registry status (linked / pending / …). */
  status: string;
  maintenance: boolean;
  createdAt: string;
  /** Whether the node's ingest has run, so streams may go to it. Null for OBS
   *  nodes, and when it couldn't be read. */
  ready: boolean | null;
  /** "unknown" = no health URL to probe (e.g. still pending), or, with a
   *  detail, nothing to go by. */
  health: "healthy" | "unreachable" | "unknown";
  healthDetail: string | null;
  healthLatencyMs: number | null;
  lastMetricAt: string | null;
}

interface RegistryRow {
  id: string;
  name: string;
  status: string;
  maintenance: boolean;
  created_at: string;
  ready: boolean | null;
  address: string | null;
  healthUrl: string | null;
}

async function loadRegistryRows(kind: "ingest" | "obs"): Promise<RegistryRow[]> {
  if (kind === "obs") {
    const { data, error } = await listNodeRegistryRows(supabaseAdmin);
    if (error || !data) throw new Error(`Couldn't load obs_nodes: ${error}`);
    return data.map((n) => ({
      id: n.id,
      name: n.name,
      status: n.status,
      maintenance: n.maintenance,
      created_at: n.created_at,
      ready: null,
      address: n.api_url ? n.api_url.replace(/^https?:\/\//, "").replace(/\/$/, "") : null,
      healthUrl: n.api_url ? `${n.api_url.replace(/\/$/, "")}/health` : null,
    }));
  }
  const { data, error } = await listIngestNodeRegistryRows(supabaseAdmin);
  if (error || !data) throw new Error(`Couldn't load ingest_nodes: ${error}`);
  return data.map((n) => ({
    id: n.id,
    name: n.name,
    status: n.status,
    maintenance: n.maintenance,
    created_at: n.created_at,
    ready: n.ready_at === undefined ? null : n.ready_at !== null,
    address: n.tailscale_ip ?? null,
    healthUrl: n.tailscale_ip ? `http://${n.tailscale_ip}:8090/health` : null,
  }));
}

type NodeHealth = Pick<FleetNode, "health" | "healthDetail" | "healthLatencyMs">;

const NOTHING_TO_ASK: NodeHealth = { health: "unknown", healthDetail: null, healthLatencyMs: null };

async function probeHealth(url: string): Promise<NodeHealth> {
  const started = performance.now();
  const answer = (ok: boolean, detail: string): NodeHealth => ({
    health: ok ? "healthy" : "unreachable",
    healthDetail: detail,
    healthLatencyMs: Math.round(performance.now() - started),
  });
  try {
    const res = await fetchNodeHealth(url, FLEET_PROBE_TIMEOUT_MS);
    return answer(res.ok, `HTTP ${res.status}`);
  } catch (err) {
    return answer(false, err instanceof Error ? err.message : String(err));
  }
}

/** The health of a node that reports it itself: it only does so while it is healthy. */
function reportedHealth(lastReportAt: string | undefined): NodeHealth {
  const recent = lastReportAt !== undefined && Date.now() - new Date(lastReportAt).getTime() <= NODE_SILENT_AFTER_MS;
  return recent
    ? { health: "healthy", healthDetail: null, healthLatencyMs: null }
    : { health: "unreachable", healthDetail: "Stopped reporting its health", healthLatencyMs: null };
}

export async function getFleet(kind: "ingest" | "obs"): Promise<FleetNode[]> {
  const rows = await loadRegistryRows(kind);
  if (rows.length === 0) return [];

  // Last metric write per node — tolerated to fail (Influx down ≠ no fleet).
  let lastSeenByNode = new Map<string, string>();
  // The nodes that report their health themselves; null when that couldn't be read.
  let reporters: Set<string> | null = new Set();
  try {
    const [lastWrites, reporting] = await Promise.all([
      queryLastWriteByTag(kind === "obs" ? "obs_node" : "host_system", "node_id", "24h"),
      kind === "ingest" ? queryNodesReportingHealth("24h") : [],
    ]);
    lastSeenByNode = new Map(lastWrites.map((w) => [w.tagValue, w.lastSeen]));
    reporters = new Set(reporting);
  } catch {
    // charts on the same page will surface an Influx outage
    if (kind === "ingest") reporters = null;
  }

  async function healthOf(row: RegistryRow): Promise<NodeHealth> {
    if (reporters?.has(row.id)) return reportedHealth(lastSeenByNode.get(row.id));
    if (!row.healthUrl) return NOTHING_TO_ASK;
    const probed = await probeHealth(row.healthUrl);
    // No answer says nothing about a node that may be one that reports itself.
    if (reporters === null && probed.health === "unreachable") {
      return { ...NOTHING_TO_ASK, healthDetail: "Couldn't read its last report" };
    }
    return probed;
  }

  return Promise.all(
    rows.map(async (row): Promise<FleetNode> => ({
      id: row.id,
      name: row.name,
      address: row.address,
      status: row.status,
      maintenance: row.maintenance,
      createdAt: row.created_at,
      ready: row.ready,
      ...(await healthOf(row)),
      lastMetricAt: lastSeenByNode.get(row.id) ?? null,
    })),
  );
}
