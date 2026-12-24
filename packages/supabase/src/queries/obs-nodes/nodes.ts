import type { SupabaseClient } from "@supabase/supabase-js";
import { reportError } from "@repo/sentry";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

/** The OBS node registry: rows, capacity, and the install-time claim flow. */

type ObsNodeRow = Database["public"]["Tables"]["obs_nodes"]["Row"];

/** A node row as admin pages and the node itself see it: no claim-token hash. */
export type ObsNode = Omit<ObsNodeRow, "claim_token_hash">;

/**
 * Every obs_nodes column except the claim-token hash. Every read and every
 * write's returned row uses this list instead of "*" (GET /me sends the row to
 * the node), so a new secret column stays out until it's added here.
 */
export const OBS_NODE_COLUMNS =
  "id, name, status, maintenance, api_url, tailscale_ip, hostname, gpu_bus_id, gpu_model, total_vram_mb, ram_total_mb, cpu_cores, storage_total_mb, max_instances, max_encoder_sessions, claim_token_expires_at, created_at, updated_at" as const;

/** What the fleet overview needs: identity, status and the api_url it probes. */
export const OBS_NODE_REGISTRY_COLUMNS = "id, name, status, maintenance, created_at, api_url" as const;

export type ObsNodeRegistryRow = Pick<ObsNodeRow, "id" | "name" | "status" | "maintenance" | "created_at" | "api_url">;

export interface ObsNodeCapacity {
  name: string;
  max_instances: number;
  /** Where callers reach the node's API. Optional at creation: the node fills
   *  it in itself (http://<tailscale_ip>:3000) when it links, see
   *  updateNodeTailscaleIp. An admin can still override it, e.g. with a
   *  Cloudflare Tunnel hostname for browser access from outside the tailnet. */
  api_url: string | null;
}

export interface ObsNodeInstanceOwner {
  id: string;
  user_id: string;
  container_name: string;
  status: string;
  owner_name: string | null;
  owner_email: string | null;
}

export interface ObsNodeInstanceDetail {
  id: string;
  user_id: string;
  node_id: string;
  container_id: string | null;
  container_name: string;
  resolution: string;
  status: string;
  vram_allocated_mb: number;
  memory_mb: number;
  cpu_quota: number;
  shm_size: string;
  subscription_id: string | null;
  config_template: string | null;
  storage_quota_mb: number | null;
  used_storage_bytes: number | null;
  created_at: string;
  updated_at: string;
  owner_name: string | null;
  owner_email: string | null;
}

export interface ObsNodeClaimFields {
  claim_token_hash: string;
  claim_token_expires_at: string;
}

export async function listNodes(client: DBClient): Promise<{ data: ObsNode[] | null; error: string | null }> {
  const { data, error } = await client.from("obs_nodes").select(OBS_NODE_COLUMNS).order("created_at", { ascending: false });
  return { data, error: error?.message ?? null };
}

/** The registry rows the fleet overview probes; polled by the admin metrics pages. */
export async function listNodeRegistryRows(
  client: DBClient,
): Promise<{ data: ObsNodeRegistryRow[] | null; error: string | null }> {
  const { data, error } = await client
    .from("obs_nodes")
    .select(OBS_NODE_REGISTRY_COLUMNS)
    .order("created_at", { ascending: false });
  return { data, error: error?.message ?? null };
}

export async function getNodeById(client: DBClient, id: string): Promise<ObsNode | null> {
  const { data, error } = await client.from("obs_nodes").select(OBS_NODE_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw error;
  return data;
}

// Postgres unique_violation. obs_nodes.name has a UNIQUE constraint
// (obs_nodes_name_key) since the name doubles as the node's hostname -- two
// nodes sharing one would mean two machines claiming the same hostname.
// Translate the raw constraint-violation message into something an admin
// can act on, rather than surfacing Postgres's internal wording.
function describeNodeError(error: { code?: string; message: string } | null): string | null {
  if (!error) return null;
  if (error.code === "23505") return "A node with this name already exists. Names must be unique.";
  reportError(error, "obs-nodes.save");
  return "Couldn't save the node. Try again?";
}

export async function createNode(
  client: DBClient,
  fields: ObsNodeCapacity & ObsNodeClaimFields,
): Promise<{ data: ObsNode | null; error: string | null }> {
  const { data, error } = await client
    .from("obs_nodes")
    .insert({ ...fields, status: "pending" })
    .select(OBS_NODE_COLUMNS)
    .single();
  return { data, error: describeNodeError(error) };
}

export async function updateNodeCapacity(
  client: DBClient,
  id: string,
  fields: Partial<ObsNodeCapacity>,
): Promise<{ data: ObsNode | null; error: string | null }> {
  const { data, error } = await client.from("obs_nodes").update(fields).eq("id", id).select(OBS_NODE_COLUMNS).single();
  return { data, error: describeNodeError(error) };
}

/** Self-reported by the node itself once it actually has a Tailscale IP --
 *  at /claim time (deferred-join case) the node hasn't joined the tailnet
 *  yet, since the auth key it needs to join comes back IN the claim
 *  response, so tailscale_ip is unknown until after that response lands.
 *
 *  Fills api_url only when it is still blank: docker-compose.yml binds the
 *  node's API to loopback and `${TAILSCALE_IP}:3000`, so the tailnet URL is
 *  the one default reachable from other hosts -- unless an admin deliberately
 *  pointed api_url elsewhere (the node's Cloudflare Tunnel hostname, for
 *  browser access), and that choice must win. The port is fixed at 3000 for
 *  the same reason. Read-then-update
 *  rather than one conditional statement because PostgREST can't express
 *  COALESCE(NULLIF(api_url, ''), ...) without an RPC. */
export async function updateNodeTailscaleIp(
  client: DBClient,
  id: string,
  tailscaleIp: string,
): Promise<{ data: ObsNode | null; error: string | null }> {
  const current = await getNodeById(client, id);
  if (!current) return { data: null, error: "Node not found" };

  const patch: Database["public"]["Tables"]["obs_nodes"]["Update"] = { tailscale_ip: tailscaleIp };
  if (!current.api_url?.trim()) patch.api_url = `http://${tailscaleIp}:3000`;

  const { data, error } = await client.from("obs_nodes").update(patch).eq("id", id).select(OBS_NODE_COLUMNS).single();
  return { data, error: error?.message ?? null };
}

export async function deleteNode(client: DBClient, id: string): Promise<{ error: string | null }> {
  const { error } = await client.from("obs_nodes").delete().eq("id", id);
  if (!error) return { error: null };
  // foreign_key_violation: something still points at the node.
  if (error.code === "23503") return { error: "This node still has instances or sessions. Remove those first." };
  reportError(error, "obs-nodes.delete");
  return { error: "Couldn't delete the node. Try again?" };
}

/** Looks up by hash regardless of status, so an already-linked row from a
 * near-simultaneous replay is still found (lets the claim endpoint return 409
 * instead of a misleading 404). */
export async function claimNodeByTokenHash(client: DBClient, tokenHash: string): Promise<ObsNode | null> {
  const { data, error } = await client.from("obs_nodes").select(OBS_NODE_COLUMNS).eq("claim_token_hash", tokenHash).maybeSingle();
  if (error) throw error;
  return data;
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
export interface ObsNodeSelfReportedFields {
  gpu_bus_id: string;
  total_vram_mb?: number;
  ram_total_mb?: number;
  cpu_cores?: number;
  gpu_model?: string;
  storage_total_mb?: number;
  hostname: string;
}

// Twin of consumeIngestClaimToken in ingest/nodes.ts on purpose: the two node
// tables have their own columns, and a shared helper needs a generic over both.
export async function consumeClaimToken(
  client: DBClient,
  tokenHash: string,
  fields: ObsNodeSelfReportedFields,
): Promise<ObsNode | null> {
  const { data, error } = await client
    .from("obs_nodes")
    .update({
      status: "linked",
      claim_token_hash: null,
      claim_token_expires_at: null,
      ...fields,
    })
    .eq("claim_token_hash", tokenHash)
    .neq("status", "linked")
    .gt("claim_token_expires_at", new Date().toISOString())
    .select(OBS_NODE_COLUMNS)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** Instances currently provisioned on a node, joined with their owner's name/email
 * for the admin-only Nodes metrics view (end users never see other owners).
 * obs_instances.user_id has no FK to public.users (only to auth.users), so this
 * is two queries merged in app code rather than a single PostgREST embed. */
export async function listInstancesByNodeWithOwner(
  client: DBClient,
  nodeId: string,
): Promise<ObsNodeInstanceOwner[]> {
  const { data: instances, error } = await client
    .from("obs_instances")
    .select("id, user_id, container_name, status")
    .eq("node_id", nodeId);

  if (error) throw error;
  if (instances.length === 0) return [];

  const userIds = [...new Set(instances.map((i) => i.user_id))];
  const { data: owners, error: ownersError } = await client.from("users").select("id, name, email").in("id", userIds);
  if (ownersError) throw ownersError;
  const ownerById = new Map(owners.map((o) => [o.id, o]));

  return instances.map((row) => ({
    id: row.id,
    user_id: row.user_id,
    container_name: row.container_name,
    status: row.status,
    owner_name: ownerById.get(row.user_id)?.name ?? null,
    owner_email: ownerById.get(row.user_id)?.email ?? null,
  }));
}
