import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { type LiveIngestNode, listLiveIngestNodes } from "@repo/supabase/queries/ingest/regions";
import { env } from "@/env";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { accountHasLiveAccess } from "@/modules/live-sessions/access";
import type { LiveIngestEndpoint } from "@/schemas/env";

// Ingest regions for the phone app: GET /api/live/regions lists the regions
// that have a live node (ingest_regions + ingest_nodes), and a new session
// gets a node in the region the phone asked for. With no live node in the
// database at all, sessions use LIVE_INGEST_ENDPOINTS (dev rigs) and have no
// region.

export interface LiveRegion {
  id: string;
  label: string;
  /** One live node of the region, for the phone's ping. */
  ping: LiveIngestEndpoint;
}

export interface LiveRegionList {
  regions: LiveRegion[];
  /** The first region, null when there is none. */
  default: string | null;
}

/** Listing regions: 30 a minute per user. A phone lists them when it opens the stream screen. */
const LIST_WINDOW_MS = 60 * 1000;
const LISTS_PER_USER = 30;
const lists = new AttemptLimiter({ windowMs: LIST_WINDOW_MS });

/** Tests only. */
export function resetLiveRegionLimits(): void {
  lists.clear();
}

const endpoint = (node: LiveIngestNode): LiveIngestEndpoint => ({ host: node.host, port: node.live_port });

/**
 * The nodes come ordered by region, then node name (liveNodesFromRows), so
 * each region's first node is its ping target and the first region is the
 * default.
 */
export function regionsFromNodes(nodes: LiveIngestNode[]): LiveRegionList {
  const regions: LiveRegion[] = [];
  for (const node of nodes.filter((n) => !n.maintenance)) {
    if (regions.at(-1)?.id !== node.region.id) regions.push({ id: node.region.id, label: node.region.label, ping: endpoint(node) });
  }
  return { regions, default: regions[0]?.id ?? null };
}

/** The live nodes, or null when the database fails (reported). */
export async function loadLiveNodes(): Promise<LiveIngestNode[] | null> {
  const { data, error } = await listLiveIngestNodes(supabase);
  if (error === null && data) return data;
  // Only a generic message: the error text can name hosts.
  reportError(new Error("list live ingest nodes failed"), "live-sessions.regions");
  return null;
}

export type ListLiveRegionsResult =
  | { ok: true; list: LiveRegionList }
  | { ok: false; reason: "no_access" | "failed" }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number };

/** GET /api/live/regions. Only accounts with Live access see node addresses. */
export async function listLiveRegions(userId: string): Promise<ListLiveRegionsResult> {
  const wait = lists.take([{ key: `user:${userId}`, limit: LISTS_PER_USER }]);
  if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };
  try {
    if (!(await accountHasLiveAccess(userId))) return { ok: false, reason: "no_access" };
  } catch (err) {
    reportError(err, "live-sessions.regions", { user_id: userId });
    return { ok: false, reason: "failed" };
  }
  const nodes = await loadLiveNodes();
  if (!nodes) return { ok: false, reason: "failed" };
  return { ok: true, list: regionsFromNodes(nodes) };
}

export interface IngestTarget {
  /** The region used, null on the LIVE_INGEST_ENDPOINTS fallback. */
  region: string | null;
  /** Empty when there is nowhere to stream to. */
  ingest: LiveIngestEndpoint[];
  /** The node the session is bound to (SWIRL-418), null on the LIVE_INGEST_ENDPOINTS fallback. */
  node_id: string | null;
}

/**
 * The node a new session streams to: one in the asked region when it has a
 * live node, else in the default (first) region; an unknown region never
 * fails. Nodes in maintenance take no new accounts. null when none is left.
 */
export function pickIngestNode(all: LiveIngestNode[], region: string | undefined, random: () => number = Math.random): LiveIngestNode | null {
  const nodes = all.filter((n) => !n.maintenance);
  const first = nodes[0];
  if (!first) return null;
  const id = region !== undefined && nodes.some((n) => n.region.id === region) ? region : first.region.id;
  const inRegion = nodes.filter((n) => n.region.id === id);
  // shortcut: random node, no load or capacity check; upgrade when nodes report load
  return inRegion[Math.floor(random() * inRegion.length)] ?? first;
}

/** A phone session's target on `node`; no node: LIVE_INGEST_ENDPOINTS with no region. */
export function phoneTarget(node: LiveIngestNode | null): IngestTarget {
  if (!node) return { region: null, ingest: env.LIVE_INGEST_ENDPOINTS, node_id: null };
  return { region: node.region.id, ingest: [endpoint(node)], node_id: node.id };
}

/** Where a new session streams to (pickIngestNode); no live node at all: LIVE_INGEST_ENDPOINTS with no region. */
export function pickIngestTarget(nodes: LiveIngestNode[], region: string | undefined, random: () => number = Math.random): IngestTarget {
  return phoneTarget(pickIngestNode(nodes, region, random));
}

/**
 * The first of `nodeIds` (another session's nodes, newest first) that is in
 * `nodes`, or null: a session follows the node of the account's other side
 * so phone feed and OBS plugin meet on one node (SWIRL-418), also onto a
 * node in maintenance, so maintenance never splits a running account.
 */
export function boundNode(nodes: LiveIngestNode[], nodeIds: string[]): LiveIngestNode | null {
  for (const id of nodeIds) {
    const node = nodes.find((n) => n.id === id);
    if (node) return node;
  }
  return null;
}
