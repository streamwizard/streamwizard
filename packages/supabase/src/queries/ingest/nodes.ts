import type { SupabaseClient } from "@supabase/supabase-js";
import { reportError } from "@repo/sentry";
import { codeOnlyError } from "../../lib/code-only-error";
import type { Database } from "../../types/supabase";
import { endOlderNodeKeys, linkNodeByReplacementKey } from "../obs-nodes/node-keys";

type DBClient = SupabaseClient<Database>;

type IngestNodeRow = Database["public"]["Tables"]["ingest_nodes"]["Row"];
type IngestNodeSecretColumn =
  | "claim_token_hash"
  | "control_secret_ciphertext"
  | "control_secret_iv"
  | "control_secret_tag";

/** Read only where needed (ready_at: getActiveIngestNodeHosts and the fleet
 *  overview; the StreamWizard Live ones: ./regions and listIngestNodes;
 *  nic_capacity_mbps: the admin page), so
 *  every other read works on a database without the column. */
type IngestNodeNewerColumn =
  | "ready_at"
  | "region_id"
  | "live_port"
  | "plugin_host"
  | "plugin_port"
  | "ingest_version"
  | "nic_capacity_mbps";

/**
 * An ingest node as admin pages and the node itself see it: no claim hash, no
 * control-secret columns.
 */
export type IngestNode = Omit<IngestNodeRow, IngestNodeSecretColumn | IngestNodeNewerColumn>;

/** An ingest node on the admin page. */
export type ListedIngestNode = IngestNode & {
  /** The build its ingest reported last, null before the first report. Undefined on a database without the column. */
  ingest_version?: string | null;
  /** The speed of its network card, null when nobody set it. Undefined on a database without the column. */
  nic_capacity_mbps?: number | null;
};

/**
 * Every ingest_nodes column except the claim-token hash and the encrypted
 * control secret. Every read and every write's returned row uses this list
 * instead of "*", so a new secret column stays out until it's added here.
 */
export const INGEST_NODE_COLUMNS =
  "id, name, status, maintenance, hostname, public_hostname, public_ip, lan_ip, tailscale_ip, cpu_cores, ram_total_mb, storage_total_mb, max_concurrent_sessions, claim_token_expires_at, created_at, updated_at" as const;

/** What the fleet overview needs: identity, status and the tailnet address it probes. It reads ready_at next to these. */
export const INGEST_NODE_REGISTRY_COLUMNS = "id, name, status, maintenance, created_at, tailscale_ip" as const;

export type IngestNodeRegistryRow = Pick<IngestNodeRow, "id" | "name" | "status" | "maintenance" | "created_at" | "tailscale_ip"> & {
  /** When its ingest first ran. Undefined on a database without the column. */
  ready_at?: string | null;
};

export interface IngestNodeCapacity {
  name: string;
  max_concurrent_sessions: number | null;
  /** Speed of its network card, for the alert on a full line. null: counted as 1000. */
  nic_capacity_mbps: number | null;
  /** Admin-set public FQDN encoders connect to (e.g. ingest-01.streamwizard.org).
   * null when ops hasn't pointed a domain at this box yet. */
  public_hostname: string | null;
}

export interface IngestNodeClaimFields {
  claim_token_hash: string;
  claim_token_expires_at: string;
}

export async function listIngestNodes(client: DBClient): Promise<{ data: ListedIngestNode[] | null; error: string | null }> {
  const withVersion = await client
    .from("ingest_nodes")
    .select(`${INGEST_NODE_COLUMNS}, ingest_version, nic_capacity_mbps`)
    .order("created_at", { ascending: false });
  // undefined_column: a database without one of the newer columns yet.
  if (withVersion.error?.code !== "42703") return { data: withVersion.data, error: withVersion.error?.message ?? null };
  const { data, error } = await client
    .from("ingest_nodes")
    .select(INGEST_NODE_COLUMNS)
    .order("created_at", { ascending: false });
  return { data, error: error?.message ?? null };
}

/** The registry rows the fleet overview probes; polled by the admin metrics pages. */
export async function listIngestNodeRegistryRows(
  client: DBClient,
): Promise<{ data: IngestNodeRegistryRow[] | null; error: string | null }> {
  const withReadyAt = await client
    .from("ingest_nodes")
    .select(`${INGEST_NODE_REGISTRY_COLUMNS}, ready_at`)
    .order("created_at", { ascending: false });
  // undefined_column: a database without ready_at yet.
  if (withReadyAt.error?.code !== "42703") return { data: withReadyAt.data, error: withReadyAt.error?.message ?? null };
  const { data, error } = await client
    .from("ingest_nodes")
    .select(INGEST_NODE_REGISTRY_COLUMNS)
    .order("created_at", { ascending: false });
  return { data, error: error?.message ?? null };
}

export async function getIngestNodeById(client: DBClient, id: string): Promise<IngestNode | null> {
  const { data, error } = await client.from("ingest_nodes").select(INGEST_NODE_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw error;
  return data;
}

export interface IngestNodeHosts {
  /** Admin-set public FQDN encoders connect to, preferred over public_ip when set. */
  public_hostname: string | null;
  /** Public IP encoders push their SRT/SRTLA feed to (fallback when no domain is set). */
  public_ip: string | null;
  /** Tailnet IP a cloud OBS instance pulls the feed from. */
  tailscale_ip: string | null;
}

/** The node users' ingest keys resolve to. v1 runs a single ingest node, so
 * this returns the most recently claimed one whose ingest runs (ready_at, see
 * markIngestNodeReady); when multi-node lands this is the seam to replace with
 * a per-user assignment lookup.
 * Null only when no node is ready: callers then show a fallback host, so a
 * failed read throws. */
export async function getActiveIngestNodeHosts(client: DBClient): Promise<IngestNodeHosts | null> {
  const linked = () =>
    client
      .from("ingest_nodes")
      .select("public_hostname, public_ip, tailscale_ip")
      .eq("status", "linked")
      .order("created_at", { ascending: false })
      .limit(1);
  let { data, error } = await linked().not("ready_at", "is", null).maybeSingle();
  // undefined_column: a database without ready_at yet. Every linked node counts.
  if (error?.code === "42703") ({ data, error } = await linked().maybeSingle());
  if (error) throw error;
  return data;
}

/** Which of these nodes may work for us: they exist and are linked. */
export async function selectLinkedIngestNodeIds(client: DBClient, ids: string[]): Promise<string[]> {
  const { data, error } = await client.from("ingest_nodes").select("id").in("id", ids).eq("status", "linked");
  if (error) throw error;
  return data.map((node) => node.id);
}

/** Records that the node's ingest runs, so streams may go to it. Only the
 * first call changes the row. */
export async function markIngestNodeReady(client: DBClient, id: string): Promise<void> {
  const { error } = await client
    .from("ingest_nodes")
    .update({ ready_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "linked")
    .is("ready_at", null);
  if (error) throw error;
}

// Postgres unique_violation. ingest_nodes.name has a UNIQUE constraint
// (ingest_nodes_name_key) since the name doubles as the node's hostname --
// two nodes sharing one would mean two machines claiming the same hostname.
// Translate the raw constraint-violation message into something an admin
// can act on, rather than surfacing Postgres's internal wording.
function describeIngestNodeError(error: { code?: string; message: string } | null): string | null {
  if (!error) return null;
  if (error.code === "23505") return "A node with this name already exists. Names must be unique.";
  reportError(error, "ingest-nodes.save");
  return "Couldn't save the node. Try again?";
}

/** What the admin page set comes back with the row, so the form shows it again. */
const SAVED_NODE_COLUMNS = `${INGEST_NODE_COLUMNS}, ingest_version, nic_capacity_mbps` as const;

export async function createIngestNode(
  client: DBClient,
  fields: IngestNodeCapacity & IngestNodeClaimFields,
): Promise<{ data: ListedIngestNode | null; error: string | null }> {
  const { data, error } = await client
    .from("ingest_nodes")
    .insert({ ...fields, status: "pending" })
    .select(SAVED_NODE_COLUMNS)
    .single();
  return { data, error: describeIngestNodeError(error) };
}

export async function updateIngestNodeCapacity(
  client: DBClient,
  id: string,
  fields: IngestNodeCapacity,
): Promise<{ data: ListedIngestNode | null; error: string | null }> {
  const { data, error } = await client.from("ingest_nodes").update(fields).eq("id", id).select(SAVED_NODE_COLUMNS).single();
  return { data, error: describeIngestNodeError(error) };
}

export async function deleteIngestNode(client: DBClient, id: string): Promise<{ error: string | null }> {
  const { error } = await client.from("ingest_nodes").delete().eq("id", id);
  if (!error) return { error: null };
  // foreign_key_violation: something still points at the node.
  if (error.code === "23503") return { error: "This node still has instances or sessions. Remove those first." };
  reportError(error, "ingest-nodes.delete");
  return { error: "Couldn't delete the node. Try again?" };
}

/** Looks up by hash regardless of status, so an already-linked row from a
 * near-simultaneous replay is still found (lets the claim endpoint return 409
 * instead of a misleading 404). */
export async function claimIngestNodeByTokenHash(client: DBClient, tokenHash: string): Promise<IngestNode | null> {
  const { data, error } = await client
    .from("ingest_nodes")
    .select(INGEST_NODE_COLUMNS)
    .eq("claim_token_hash", tokenHash)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export interface IngestNodeSelfReportedFields {
  cpu_cores?: number;
  ram_total_mb?: number;
  storage_total_mb?: number;
  public_ip?: string | null;
  lan_ip?: string | null;
  tailscale_ip?: string | null;
  hostname: string;
  control_secret_ciphertext: string;
  control_secret_iv: string;
  control_secret_tag: string;
}

/** Atomically transitions a pending, unexpired node to linked in one UPDATE,
 * scoped by the same predicates the caller already checked. Under concurrent
 * claims with the same token, only the first UPDATE to acquire the row lock
 * actually matches -- once it commits (nulling claim_token_hash in the same
 * statement), every other concurrent UPDATE re-evaluates the WHERE clause
 * against that committed state and matches zero rows. Returns null if the
 * preconditions (hash match, not already linked, not expired) didn't hold by
 * the time this statement ran; the caller does a separate read-only lookup
 * only to pick the right error status code, never to decide the mutation. */
// Twin of consumeClaimToken in obs-nodes/nodes.ts on purpose: the two node
// tables have their own columns, and a shared helper needs a generic over both.
export async function consumeIngestClaimToken(
  client: DBClient,
  tokenHash: string,
  fields: IngestNodeSelfReportedFields,
): Promise<IngestNode | null> {
  const { data, error } = await client
    .from("ingest_nodes")
    .update({
      status: "linked",
      claim_token_hash: null,
      claim_token_expires_at: null,
      ...fields,
    })
    .eq("claim_token_hash", tokenHash)
    .neq("status", "linked")
    .gt("claim_token_expires_at", new Date().toISOString())
    .select(INGEST_NODE_COLUMNS)
    .maybeSingle();
  if (error) throw error;
  return data;
}

// ── Node API keys ────────────────────────────────────────────────────────────

export interface IngestNodeApiKeyFields {
  key_hash: string;
}

/** Stores the SHA-256 hash of an ingest node's API key, the only thing
 *  ingestNodeAuth needs. No encrypted copy, so TOKEN_ENCRYPTION_KEY can't
 *  rebuild it. */
export async function insertIngestNodeApiKey(
  client: DBClient,
  nodeId: string,
  fields: IngestNodeApiKeyFields,
): Promise<void> {
  const { error } = await client.from("ingest_node_api_keys").insert({ node_id: nodeId, ...fields });
  if (error) throw error;
}

/** Returns the node_id for the given key hash, or null when there is no such
 *  key or its node is not linked (pending or disabled). Used by
 *  ingestNodeAuth. A replacement key takes over here, see
 *  obs-nodes/node-keys.ts. Throws on a failed read: null is cached and
 *  answered as a wrong key. */
export async function lookupIngestNodeByApiKeyHash(
  client: DBClient,
  keyHash: string,
): Promise<string | null> {
  const { data, error } = await client
    .from("ingest_node_api_keys")
    .select("node_id, created_at, ingest_nodes!inner(status)")
    .eq("key_hash", keyHash)
    .eq("ingest_nodes.status", "linked")
    .maybeSingle();
  if (error) throw error;
  if (!data) return linkNodeByReplacementKey(client, "ingest", keyHash);
  await endOlderNodeKeys(client, "ingest", data.node_id, data.created_at);
  return data.node_id;
}

/** What a linked node reports about itself after the claim. */
export interface IngestNodeSelfReport {
  /** Unknown at the claim of a node that joins the tailnet later: the auth key it needs for that is in the claim's answer. */
  tailscale_ip?: string;
  /** The build of its ingest (the image tag), whenever it changes. */
  ingest_version?: string;
}

/** Stores what the node reported. Throws the database's error code only: the row holds the node's addresses. */
export async function updateIngestNodeSelfReport(
  client: DBClient,
  id: string,
  report: IngestNodeSelfReport,
): Promise<IngestNode> {
  const { data, error } = await client
    .from("ingest_nodes")
    .update(report)
    .eq("id", id)
    .select(INGEST_NODE_COLUMNS)
    .single();
  if (error) throw codeOnlyError(error);
  return data;
}
