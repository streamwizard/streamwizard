import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

/**
 * An ingest node a phone can stream to with the StreamWizard Live protocol:
 * linked, not in maintenance, with a host, a live_port and an active region.
 */
export interface LiveIngestNode {
  name: string;
  host: string;
  live_port: number;
  region: { id: string; label: string; sort: number };
}

/** The columns listLiveIngestNodes reads, one row per node with its region embedded. */
export interface LiveIngestNodeRow {
  name: string;
  status: string;
  maintenance: boolean;
  public_hostname: string | null;
  public_ip: string | null;
  live_port: number | null;
  region: { id: string; label: string; sort: number; active: boolean } | null;
}

/**
 * Keeps the rows that are live nodes, ordered by region sort, region id,
 * then node name. The query already narrows most of this; the full rule
 * lives here so it is the same everywhere and can be tested without a DB.
 */
export function liveNodesFromRows(rows: LiveIngestNodeRow[]): LiveIngestNode[] {
  const nodes: LiveIngestNode[] = [];
  for (const row of rows) {
    const host = row.public_hostname ?? row.public_ip;
    if (row.status !== "linked" || row.maintenance || !host || row.live_port === null || !row.region?.active) continue;
    const { id, label, sort } = row.region;
    nodes.push({ name: row.name, host, live_port: row.live_port, region: { id, label, sort } });
  }
  const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return nodes.sort((a, b) => a.region.sort - b.region.sort || byText(a.region.id, b.region.id) || byText(a.name, b.name));
}

/** Every live ingest node with its region, in one query (service role: both tables have no user policies). */
export async function listLiveIngestNodes(client: DBClient): Promise<{ data: LiveIngestNode[] | null; error: string | null }> {
  const { data, error } = await client
    .from("ingest_nodes")
    .select("name, status, maintenance, public_hostname, public_ip, live_port, region:ingest_regions!inner(id, label, sort, active)")
    .eq("status", "linked")
    .eq("maintenance", false)
    .not("live_port", "is", null);
  if (error) return { data: null, error: error.message };
  return { data: liveNodesFromRows(data), error: null };
}
