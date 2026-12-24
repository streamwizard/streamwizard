import { supabase } from "@repo/supabase";
import { type LiveIngestNode, listLiveIngestNodes } from "@repo/supabase/queries/ingest/regions";
import { env } from "@/env";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { reportThrottled } from "@/lib/report-throttled";
import { accountMayOpenSession } from "@/modules/live-sessions/access";
import type { LiveIngestEndpoint } from "@/schemas/env";

// Where a live session streams to. The phone lists the regions that have a
// live ingest node and pings one node of each; a new session gets a node in
// the region it asks for. As long as no node takes new accounts (there is none,
// or all of them are in maintenance), sessions use LIVE_INGEST_ENDPOINTS and
// have no region.

export interface LiveRegion {
  id: string;
  label: string;
  /** One of the region's nodes, for the phone to ping. */
  ping: LiveIngestEndpoint;
}

export interface LiveRegionList {
  regions: LiveRegion[];
  /** The id of the first region. null when there is none. */
  default: string | null;
}

export interface IngestTarget {
  /** null for a session on LIVE_INGEST_ENDPOINTS. */
  region: string | null;
  /** Empty when there is nowhere to stream to. */
  ingest: LiveIngestEndpoint[];
  /** The node the session is bound to. null for a session on LIVE_INGEST_ENDPOINTS. */
  node_id: string | null;
}

/** The app lists the regions when it opens the stream screen. */
const LISTS_PER_USER = 30;
const lists = new AttemptLimiter({ windowMs: 60 * 1000 });

/** Tests only. */
export function resetLiveRegionLimits(): void {
  lists.clear();
}

const phoneEndpoint = (node: LiveIngestNode): LiveIngestEndpoint => ({ host: node.host, port: node.live_port });
const takesNewAccounts = (node: LiveIngestNode): boolean => !node.maintenance;

/** The nodes come sorted by region, then name, so a region's first node is the one to ping. */
export function regionsFromNodes(nodes: LiveIngestNode[]): LiveRegionList {
  const regions = new Map<string, LiveRegion>();
  for (const node of nodes.filter(takesNewAccounts)) {
    const { id, label } = node.region;
    if (!regions.has(id)) regions.set(id, { id, label, ping: phoneEndpoint(node) });
  }
  const list = [...regions.values()];
  return { regions: list, default: list[0]?.id ?? null };
}

/** The live nodes, or null when they can't be read (reported). */
export async function loadLiveNodes(): Promise<LiveIngestNode[] | null> {
  try {
    return await listLiveIngestNodes(supabase);
  } catch (err) {
    reportThrottled(err, "live-sessions.load-nodes");
    return null;
  }
}

export type ListLiveRegionsResult =
  | { ok: true; list: LiveRegionList }
  | { ok: false; reason: "no_access" | "failed" }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number };

/** GET /api/live/regions. Only an account that may open a session gets the addresses of our nodes. */
export async function listLiveRegions(userId: string): Promise<ListLiveRegionsResult> {
  const wait = lists.take([{ key: `user:${userId}`, limit: LISTS_PER_USER }]);
  if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };
  try {
    if (!(await accountMayOpenSession(userId))) return { ok: false, reason: "no_access" };
  } catch (err) {
    reportThrottled(err, "live-sessions.list-regions", { userId });
    return { ok: false, reason: "failed" };
  }
  const nodes = await loadLiveNodes();
  return nodes ? { ok: true, list: regionsFromNodes(nodes) } : { ok: false, reason: "failed" };
}

/**
 * The node for a new session: any one in the region asked for, or in the first
 * region when that one is unknown or has no node. null when no node takes new
 * accounts.
 */
export function pickIngestNode(
  all: LiveIngestNode[],
  region: string | undefined,
  random: () => number = Math.random,
): LiveIngestNode | null {
  const nodes = all.filter(takesNewAccounts);
  const inRegion = nodes.filter((node) => node.region.id === region);
  const candidates = inRegion.length > 0 ? inRegion : nodes.filter((node) => node.region.id === nodes[0]?.region.id);
  return candidates[Math.floor(random() * candidates.length)] ?? null;
}

/** Where a phone's session on this node streams to. Without a node: LIVE_INGEST_ENDPOINTS. */
export function phoneTarget(node: LiveIngestNode | null): IngestTarget {
  if (!node) return { region: null, ingest: env.LIVE_INGEST_ENDPOINTS, node_id: null };
  return { region: node.region.id, ingest: [phoneEndpoint(node)], node_id: node.id };
}

/** Where a new phone session streams to, on a node that pickIngestNode picks. */
export function pickIngestTarget(
  nodes: LiveIngestNode[],
  region: string | undefined,
  random: () => number = Math.random,
): IngestTarget {
  return phoneTarget(pickIngestNode(nodes, region, random));
}

/**
 * The first of `nodeIds` that is a live node, or null. The phone and the OBS
 * plugin of one account have to meet on one node, so a new session follows the
 * nodes of the other side's open sessions, newest first. Also onto a node in
 * maintenance: that never splits an account that is live.
 */
export function boundNode(nodes: LiveIngestNode[], nodeIds: string[]): LiveIngestNode | null {
  for (const id of nodeIds) {
    const node = nodes.find((live) => live.id === id);
    if (node) return node;
  }
  return null;
}
