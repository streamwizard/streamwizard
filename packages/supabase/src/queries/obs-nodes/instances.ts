import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;
import { type ObsNode } from "./nodes";

/** Cloud-OBS container rows: placement, lifecycle, and per-node/per-user reads. */

export type ObsInstance = Database["public"]["Tables"]["obs_instances"]["Row"];
type ObsInstanceInsert = Database["public"]["Tables"]["obs_instances"]["Insert"];
type ObsInstanceUpdate = Database["public"]["Tables"]["obs_instances"]["Update"];

/**
 * Columns an OBS node may see. Everything except the encrypted OBS WebSocket
 * and VNC password columns (the VNC password is now the Selkies viewer's
 * basic-auth password): a node gets those passwords in plaintext, for its
 * own instances only, from GET /api/obs-nodes/instances/:id/secrets, and never
 * holds TOKEN_ENCRYPTION_KEY. Every node-facing and user-facing read below uses
 * this list instead of "*", so a new secret column stays hidden until it's
 * added here. Only getInstanceObsWsPasswordFields and the PASSWORD_COLUMNS
 * read select the encrypted columns.
 */
export const NODE_INSTANCE_COLUMNS =
  "id, user_id, node_id, container_id, container_name, resolution, status, vram_allocated_mb, memory_mb, cpu_quota, shm_size, config_template, subscription_id, storage_quota_mb, used_storage_bytes, created_at, updated_at" as const;

type PasswordColumn =
  | "obs_ws_password_ciphertext"
  | "obs_ws_password_iv"
  | "obs_ws_password_tag"
  | "vnc_password_ciphertext"
  | "vnc_password_iv"
  | "vnc_password_tag";

/** An instance row as a node sees it: no password columns. */
export type NodeObsInstance = Omit<ObsInstance, PasswordColumn>;

/** The encrypted password columns of one instance. Server-side only. */
export type ObsInstancePasswordFields = Pick<ObsInstance, PasswordColumn>;

/** Instance rows of one user or one node, with the columns a node may see. */
function nodeInstances(client: DBClient, owner: "user_id" | "node_id", id: string) {
  return client.from("obs_instances").select(NODE_INSTANCE_COLUMNS).eq(owner, id);
}

/** Returns the most recent running instance for the given user, or null. */
export async function getUserRunningInstance(client: DBClient, userId: string): Promise<NodeObsInstance | null> {
  const { data, error } = await nodeInstances(client, "user_id", userId)
    .eq("status", "running")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** Returns the most recent instance for the user regardless of status, or null. */
export async function getUserLatestInstance(client: DBClient, userId: string): Promise<NodeObsInstance | null> {
  const { data, error } = await nodeInstances(client, "user_id", userId).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw error;
  return data;
}

/** A node an instance can be placed on: linked, with the address callers reach it at. */
export type AvailableObsNode = Pick<ObsNode, "id"> & { api_url: string };

/** Returns the oldest linked node that has an address and room and that
 *  answers right now, or null when there is none. A node in maintenance gets no new instances. A
 *  linked node has no address until it reports its tailnet IP (see
 *  updateNodeTailscaleIp), so it is skipped until then.
 *
 *  `answers` asks the node at that address whether it is up. Nothing is
 *  remembered, so a node that misses one check is asked again next time. */
export async function pickAvailableNode(
  client: DBClient,
  answers: (apiUrl: string) => Promise<boolean>,
): Promise<AvailableObsNode | null> {
  const { data: nodes, error: nodesError } = await client
    .from("obs_nodes")
    .select("id, api_url, max_instances, max_encoder_sessions")
    .eq("status", "linked")
    .eq("maintenance", false)
    .order("created_at", { ascending: true });
  if (nodesError) throw nodesError;

  for (const node of nodes) {
    const apiUrl = node.api_url?.trim();
    if (!apiUrl) continue;
    const { count, error } = await client
      .from("obs_instances")
      .select("id", { count: "exact", head: true })
      .eq("node_id", node.id)
      .in("status", ["creating", "running"]);
    if (error) throw error;
    // The node refuses a new instance at either limit. Without an encoder limit (null) only max_instances counts.
    const room = Math.min(node.max_instances, node.max_encoder_sessions ?? Number.POSITIVE_INFINITY);
    if ((count ?? 0) < room && (await answers(apiUrl))) return { id: node.id, api_url: apiUrl };
  }
  return null;
}

/** Looks up the node api_url for an instance the calling user owns.
 * Returns null if the instance doesn't exist or belongs to a different user. */
export async function getInstanceNodeApiUrl(
  client: DBClient,
  instanceId: string,
  userId: string,
): Promise<string | null> {
  return (await getInstanceNode(client, instanceId, userId))?.apiUrl ?? null;
}

/** The node an instance the user owns runs on: its id (the audience of a node
 *  token) and its api_url. Null if the instance doesn't exist or isn't theirs. */
export async function getInstanceNode(
  client: DBClient,
  instanceId: string,
  userId: string,
): Promise<{ nodeId: string; apiUrl: string | null } | null> {
  const { data, error } = await client
    .from("obs_instances")
    .select("node_id, obs_nodes(api_url)")
    .eq("id", instanceId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const node = Array.isArray(data.obs_nodes) ? data.obs_nodes[0] : data.obs_nodes;
  return { nodeId: data.node_id, apiUrl: node?.api_url ?? null };
}

/** An instance with its status and the node it runs on. */
export interface UserInstanceNode {
  id: string;
  /** creating, running, stopped or error, as the node last reported it. */
  status: string;
  updatedAt: string;
  nodeId: string;
  apiUrl: string | null;
}

/** Every instance a user owns, with the node it runs on: for an account
 *  deletion, which destroys each one on its node, and for the StreamWizard Live
 *  app's Cloud OBS. Reads the user's rows directly, so call it with a
 *  service-role client. Throws on error. */
export async function listUserInstanceNodes(client: DBClient, userId: string): Promise<UserInstanceNode[]> {
  const { data, error } = await client
    .from("obs_instances")
    .select("id, status, updated_at, node_id, obs_nodes(api_url)")
    .eq("user_id", userId);
  if (error) throw error;
  return (data ?? []).map((row) => {
    const node = Array.isArray(row.obs_nodes) ? row.obs_nodes[0] : row.obs_nodes;
    return { id: row.id, status: row.status, updatedAt: row.updated_at, nodeId: row.node_id, apiUrl: node?.api_url ?? null };
  });
}

const INSTANCE_KEYS_PAGE_SIZE = 500;

/** Every instance as "<userId>/<instanceId>", the shape of its storage
 *  folders. Pages by id, so it sees every row past PostgREST's max_rows. */
export async function selectAllObsInstanceKeys(client: DBClient): Promise<Set<string>> {
  const keys = new Set<string>();
  let afterId: string | null = null;
  // Stop on an empty page rather than a short one (a lower max_rows than the
  // page size would end the loop early).
  for (;;) {
    let query = client.from("obs_instances").select("id, user_id").order("id").limit(INSTANCE_KEYS_PAGE_SIZE);
    if (afterId) query = query.gt("id", afterId);
    const { data, error } = await query;
    if (error) throw error;
    if (!data || data.length === 0) return keys;
    for (const row of data) keys.add(`${row.user_id}/${row.id}`);
    afterId = data[data.length - 1]!.id;
  }
}

/** Whether an instance row with this id and owner exists. The storage sweep
 *  asks right before it deletes a folder. */
export async function obsInstanceExists(client: DBClient, instanceId: string, userId: string): Promise<boolean> {
  const { count, error } = await client
    .from("obs_instances")
    .select("id", { count: "exact", head: true })
    .eq("id", instanceId)
    .eq("user_id", userId);
  if (error) throw error;
  return (count ?? 0) > 0;
}

// ── Instance CRUD (used by node-authenticated API endpoints) ─────────────────

export async function listObsInstancesByNode(client: DBClient, nodeId: string): Promise<NodeObsInstance[]> {
  const { data, error } = await nodeInstances(client, "node_id", nodeId).order("created_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function listObsInstancesByUser(client: DBClient, userId: string): Promise<NodeObsInstance[]> {
  const { data, error } = await nodeInstances(client, "user_id", userId).order("created_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

/** Single instance by id, scoped to the calling node so one node can never
 * read another node's instance rows. */
export async function getObsInstanceByIdForNode(client: DBClient, instanceId: string, nodeId: string): Promise<NodeObsInstance | null> {
  const { data, error } = await nodeInstances(client, "node_id", nodeId).eq("id", instanceId).maybeSingle();
  if (error) throw error;
  return data;
}

/** What the obs_instances_plan_limit trigger raises when the owner's plan allows no more instances. */
const OBS_INSTANCE_LIMIT_MESSAGE = "obs_instance_limit_reached";

/** True for the error insertObsInstance throws when the plan's max_instances is reached. */
export function isObsInstanceLimitError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === "P0001" && message === OBS_INSTANCE_LIMIT_MESSAGE;
}

/** How many instances the user has, whatever their status: what a plan's max_instances counts. */
export async function countObsInstancesForUser(client: DBClient, userId: string): Promise<number> {
  const { count, error } = await client
    .from("obs_instances")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId);
  if (error) throw error;
  return count ?? 0;
}

export async function insertObsInstance(client: DBClient, fields: ObsInstanceInsert): Promise<NodeObsInstance> {
  const { data, error } = await client.from("obs_instances").insert(fields).select(NODE_INSTANCE_COLUMNS).single();
  if (error) throw error;
  return data;
}

/** Node-scoped update: the WHERE also matches node_id, so a node can only
 * mutate its own rows. Returns null when no such row belongs to the node
 * (nonexistent, or owned by another node) — the route turns that into a 404. */
export async function updateObsInstanceForNode(
  client: DBClient,
  instanceId: string,
  nodeId: string,
  fields: ObsInstanceUpdate,
): Promise<NodeObsInstance | null> {
  const { data, error } = await client
    .from("obs_instances")
    .update(fields)
    .eq("id", instanceId)
    .eq("node_id", nodeId)
    .select(NODE_INSTANCE_COLUMNS)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function updateObsInstanceByContainerIdForNode(
  client: DBClient,
  containerId: string,
  nodeId: string,
  fields: ObsInstanceUpdate,
): Promise<NodeObsInstance | null> {
  const { data, error } = await client
    .from("obs_instances")
    .update(fields)
    .eq("container_id", containerId)
    .eq("node_id", nodeId)
    .select(NODE_INSTANCE_COLUMNS)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** Applies plan-owned fields (config_template + resource snapshot) to every
 * instance a user owns. Used when their plan changes so the next container start
 * reflects the new plan. Admin/service-role only — RLS is bypassed and ownership
 * is enforced by the user_id predicate here. Returns the updated rows. */
export async function updateObsInstancesByUser(
  client: DBClient,
  userId: string,
  fields: ObsInstanceUpdate,
): Promise<ObsInstance[]> {
  const { data, error } = await client
    .from("obs_instances")
    .update(fields)
    .eq("user_id", userId)
    .select();
  if (error) throw error;
  return data ?? [];
}

/** Node-scoped delete. Returns false when nothing matched (missing, or another
 * node's row), so the caller can answer 404 instead of a silent 200. */
/** Deletes one of the node's instances. Returns the owner of the deleted row
 *  (so the caller can tell them), or null when nothing on this node matched. */
export async function deleteObsInstanceForNode(
  client: DBClient,
  instanceId: string,
  nodeId: string,
): Promise<{ user_id: string } | null> {
  const { data, error } = await client
    .from("obs_instances")
    .delete()
    .eq("id", instanceId)
    .eq("node_id", nodeId)
    .select("user_id");
  if (error) throw error;
  return data?.[0] ?? null;
}

/** The owner of one of the node's instances, or null when the id is missing or
 *  on another node. */
export async function getObsInstanceOwnerForNode(
  client: DBClient,
  instanceId: string,
  nodeId: string,
): Promise<string | null> {
  const { data, error } = await client
    .from("obs_instances")
    .select("user_id")
    .eq("id", instanceId)
    .eq("node_id", nodeId)
    .maybeSingle();
  if (error) throw error;
  return data?.user_id ?? null;
}

/** True if the user has at least one instance provisioned on this node. Gates
 * node-authenticated, user-scoped reads (e.g. the Twitch stream key) so a node
 * can only act for users it actually hosts. */
export async function userHasInstanceOnNode(client: DBClient, userId: string, nodeId: string): Promise<boolean> {
  const { count, error } = await client
    .from("obs_instances")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("node_id", nodeId);
  if (error) throw error;
  return (count ?? 0) > 0;
}

/** Instances that are up right now, for the plan sweep and for stopping a
 * user's containers when their plan goes away. */
export async function listRunningObsInstancesByNode(client: DBClient, nodeId: string): Promise<NodeObsInstance[]> {
  const { data, error } = await nodeInstances(client, "node_id", nodeId).eq("status", "running");
  if (error) throw error;
  return data ?? [];
}

/** A user's instances that are up or starting, with just what stopping them
 * needs: which node to ask and which instance. Only a running one can be stopped. */
export async function listActiveObsInstancesByUser(
  client: DBClient,
  userId: string,
): Promise<Pick<ObsInstance, "id" | "node_id" | "status">[]> {
  const { data, error } = await client
    .from("obs_instances")
    .select("id, node_id, status")
    .eq("user_id", userId)
    .in("status", ["creating", "running"]);
  if (error) throw error;
  return data ?? [];
}

/** A user's instances that live on this node — the only ones a node manager
 * can act on locally (it resolves each container_id against its own Docker). */
export async function listObsInstancesByUserOnNode(client: DBClient, userId: string, nodeId: string): Promise<NodeObsInstance[]> {
  const { data, error } = await nodeInstances(client, "user_id", userId)
    .eq("node_id", nodeId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function sumAllocatedVramForNode(client: DBClient, nodeId: string): Promise<number> {
  const { data, error } = await client
    .from("obs_instances")
    .select("vram_allocated_mb")
    .eq("node_id", nodeId)
    .eq("status", "running");
  if (error) throw error;
  return (data ?? []).reduce((sum, r) => sum + r.vram_allocated_mb, 0);
}

export async function countActiveObsInstancesForNode(client: DBClient, nodeId: string): Promise<number> {
  const { count, error } = await client
    .from("obs_instances")
    .select("id", { count: "exact", head: true })
    .eq("node_id", nodeId)
    .in("status", ["creating", "running"]);
  if (error) throw error;
  return count ?? 0;
}

export interface RunningInstanceNode {
  id: string;
  node_id: string | null;
  status: string;
  /** Joined from obs_nodes — where the node's command API lives. */
  apiUrl: string | null;
}

/**
 * The user's running instance plus its node's API URL, in one round trip.
 * Used by processes that issue OBS commands on a streamer's behalf.
 */
export async function getRunningInstanceWithNodeUrl(
  client: DBClient,
  userId: string,
): Promise<{ data: RunningInstanceNode | null; error: { message: string } | null }> {
  const { data, error } = await client
    .from("obs_instances")
    .select("id, node_id, status, obs_nodes(api_url)")
    .eq("user_id", userId)
    .eq("status", "running")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) return { data: null, error };
  if (!data) return { data: null, error: null };

  return {
    data: {
      id: data.id,
      node_id: data.node_id,
      status: data.status,
      apiUrl: (data.obs_nodes as { api_url?: string } | null)?.api_url ?? null,
    },
    error: null,
  };
}

// ── Instance secrets (rest-api only; plaintext never leaves rest-api except
// to the instance's own node, via GET /api/obs-nodes/instances/:id/secrets) ──

const PASSWORD_COLUMNS =
  "obs_ws_password_ciphertext, obs_ws_password_iv, obs_ws_password_tag, vnc_password_ciphertext, vnc_password_iv, vnc_password_tag" as const;

/** The encrypted password columns of one instance, scoped to the calling node.
 * null when the instance doesn't exist or belongs to another node. */
export async function getObsInstancePasswordFieldsForNode(
  client: DBClient,
  instanceId: string,
  nodeId: string,
): Promise<ObsInstancePasswordFields | null> {
  const { data, error } = await client
    .from("obs_instances")
    .select(PASSWORD_COLUMNS)
    .eq("id", instanceId)
    .eq("node_id", nodeId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * Stores a VNC password on a row that has none yet (rows created before the
 * VNC-password feature). Only writes while the column is still null, so two
 * concurrent callers can't overwrite each other's password: the loser gets
 * false and must re-read the row to pick up the winner's value.
 */
export async function setObsInstanceVncPasswordIfMissingForNode(
  client: DBClient,
  instanceId: string,
  nodeId: string,
  encrypted: { ciphertext: string; iv: string; tag: string },
): Promise<boolean> {
  const { data, error } = await client
    .from("obs_instances")
    .update({
      vnc_password_ciphertext: encrypted.ciphertext,
      vnc_password_iv: encrypted.iv,
      vnc_password_tag: encrypted.tag,
    })
    .eq("id", instanceId)
    .eq("node_id", nodeId)
    .is("vnc_password_ciphertext", null)
    .select("id");
  if (error) throw error;
  return (data?.length ?? 0) > 0;
}
