import type { SupabaseClient } from "@supabase/supabase-js";
import { readIngestHost } from "@repo/schemas/ingest-host";
import { withMetrics } from "../../lib/with-metrics";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

/**
 * An ingest node a phone can stream to with the StreamWizard Live protocol:
 * linked, its ingest runs (ready_at, see markIngestNodeReady), with a host, a
 * live_port and an active region. A node in maintenance takes no new accounts
 * but keeps serving the sessions that follow an open one there.
 */
export interface LiveIngestNode {
  id: string;
  name: string;
  host: string;
  live_port: number;
  region: { id: string; label: string; sort: number };
  maintenance: boolean;
  /** Where the OBS plugin dials this node; null when plugin_port is not set, or plugin_host is empty or can't be a host. */
  plugin: { host: string; port: number } | null;
}

/** The columns listLiveIngestNodes reads, one row per node with its region embedded. */
export interface LiveIngestNodeRow {
  id: string;
  name: string;
  status: string;
  ready_at: string | null;
  maintenance: boolean;
  public_hostname: string | null;
  public_ip: string | null;
  live_port: number | null;
  plugin_host: string | null;
  plugin_port: number | null;
  region: { id: string; label: string; sort: number; active: boolean } | null;
}

/**
 * Keeps the rows that are live nodes, ordered by region sort, region id, then
 * node name. The query already narrows most of this; the full rule lives here
 * so it can be tested without a database.
 */
export function liveNodesFromRows(rows: LiveIngestNodeRow[]): LiveIngestNode[] {
  const nodes: LiveIngestNode[] = [];
  for (const row of rows) {
    const host = row.public_hostname ?? row.public_ip;
    if (row.status !== "linked" || !row.ready_at || !host || row.live_port === null || !row.region?.active) continue;
    const { id, label, sort } = row.region;
    const pluginHost = readIngestHost(row.plugin_host ?? "");
    const plugin = pluginHost !== null && row.plugin_port !== null ? { host: pluginHost, port: row.plugin_port } : null;
    nodes.push({
      id: row.id,
      name: row.name,
      host,
      live_port: row.live_port,
      region: { id, label, sort },
      maintenance: row.maintenance,
      plugin,
    });
  }
  const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return nodes.sort((a, b) => a.region.sort - b.region.sort || byText(a.region.id, b.region.id) || byText(a.name, b.name));
}

const selectLiveNodeRows = withMetrics("ingest_nodes", "select", async (client: DBClient) =>
  client
    .from("ingest_nodes")
    .select(
      "id, name, status, ready_at, maintenance, public_hostname, public_ip, live_port, plugin_host, plugin_port, region:ingest_regions!inner(id, label, sort, active)",
    )
    .eq("status", "linked")
    .not("ready_at", "is", null)
    .not("live_port", "is", null),
);

/** Every live ingest node with its region, in one query (service role: both
 *  tables have no user policies). Empty only when there is none; throws on error. */
export async function listLiveIngestNodes(client: DBClient): Promise<LiveIngestNode[]> {
  const { data, error } = await selectLiveNodeRows(client);
  if (error) throw error;
  return liveNodesFromRows(data ?? []);
}
