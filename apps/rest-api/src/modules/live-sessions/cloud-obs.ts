import { signNodeToken, type NodeTokenInput } from "@repo/node-token";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { userHasActiveSubscription } from "@repo/supabase/queries/subscriptions/subscriptions";
import { env } from "@/env";
import { AttemptLimiter } from "@/lib/attempt-limiter";

/** What the phone shows for the account's Cloud OBS (SWIRL-414). */
export type CloudObsState = "running" | "starting" | "off" | "none";

/**
 * The account's instances' obs_instances.status (creating | running | stopped | error) to one
 * state: any running wins, then any creating; a user may have instances on several nodes.
 */
export function cloudObsState(statuses: readonly string[]): CloudObsState {
  if (statuses.length === 0) return "none";
  if (statuses.includes("running")) return "running";
  if (statuses.includes("creating")) return "starting";
  return "off";
}

/** The phone asks every 15 s while its live screen shows: 20 a minute per user leaves room for screen switches. */
const STATE_READS_PER_USER = 20;
const stateReads = new AttemptLimiter({ windowMs: 60 * 1000 });

/** Tests only. */
export function resetCloudObsLimits(): void {
  stateReads.clear();
  starts.clear();
  reportedNotConfigured = false;
}

export type CloudObsStateResult =
  | { ok: true; state: CloudObsState }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number }
  | { ok: false; reason: "failed" };

/**
 * GET /api/live/cloud-obs: the state of the user's Cloud OBS instances. The node manager keeps
 * obs_instances.status current (docker events and its reconcile loop).
 */
export async function getCloudObsState(userId: string): Promise<CloudObsStateResult> {
  const wait = stateReads.take([{ key: `user:${userId}`, limit: STATE_READS_PER_USER }]);
  if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };
  const { data, error } = await supabase.from("obs_instances").select("status").eq("user_id", userId);
  if (error) {
    reportError(new Error(`cloud obs status lookup failed (${error.code})`), "live-sessions.cloud-obs", { user_id: userId });
    return { ok: false, reason: "failed" };
  }
  return { ok: true, state: cloudObsState(data.map((row) => row.status)) };
}

/** A start is rare (one tap): 5 a minute per user stops a stuck button from hammering the node. */
const STARTS_PER_USER = 5;
const starts = new AttemptLimiter({ windowMs: 60 * 1000 });
/** The node answers once the container runs (config pull, plugin sync): give it 2 minutes. */
const NODE_START_TIMEOUT_MS = 120 * 1000;

export type CloudObsStartResult =
  | { ok: true; state: "running" | "starting"; accepted: boolean }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number }
  | { ok: false; reason: "no_instance" | "plan_required" | "not_configured" | "failed" };

interface StartInstanceRow {
  id: string;
  status: string;
  node_id: string;
  updated_at: string;
  obs_nodes: { api_url: string | null } | { api_url: string | null }[] | null;
}

/** What startCloudObs reaches outside this module; tests swap them. */
export interface CloudObsStartDeps {
  listInstances: (userId: string) => Promise<StartInstanceRow[]>;
  /** Same rule as the node's cloud-obs-access check ("can interact"); throws when the lookup fails. */
  hasPlan: (userId: string) => Promise<boolean>;
  signingConfigured: () => boolean;
  sign: (input: NodeTokenInput) => Promise<string>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
}

const defaultStartDeps: CloudObsStartDeps = {
  listInstances: async (userId) => {
    const { data, error } = await supabase
      .from("obs_instances")
      .select("id, status, node_id, updated_at, obs_nodes(api_url)")
      .eq("user_id", userId);
    if (error) throw new Error(`cloud obs instance lookup failed (${error.code})`);
    return data;
  },
  hasPlan: (userId) => userHasActiveSubscription(supabase, userId, "cloud_obs"),
  signingConfigured: () => Boolean(env.NODE_TOKEN_SIGNING_JWK),
  sign: signNodeToken,
  fetch: (url, init) => fetch(url, init),
};

let reportedNotConfigured = false;

/**
 * POST /api/live/cloud-obs/start: starts the user's stopped Cloud OBS on its node, as the web app
 * does, with a 60 s node token. The node call blocks until the container runs, so it runs in the
 * background and the phone polls GET /cloud-obs (the node sets the row to "creating" meanwhile).
 */
export async function startCloudObs(userId: string, deps: CloudObsStartDeps = defaultStartDeps): Promise<CloudObsStartResult> {
  const wait = starts.take([{ key: `user:${userId}`, limit: STARTS_PER_USER }]);
  if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };

  let rows: StartInstanceRow[];
  try {
    rows = await deps.listInstances(userId);
  } catch (err) {
    reportError(err, "live-sessions.cloud-obs-start", { user_id: userId });
    return { ok: false, reason: "failed" };
  }
  if (rows.some((r) => r.status === "running")) return { ok: true, state: "running", accepted: false };
  if (rows.some((r) => r.status === "creating")) return { ok: true, state: "starting", accepted: false };
  const instance = rows
    .filter((r) => r.status === "stopped" || r.status === "error")
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))[0];
  if (!instance) return { ok: false, reason: "no_instance" };

  try {
    if (!(await deps.hasPlan(userId))) return { ok: false, reason: "plan_required" };
  } catch (err) {
    reportError(err, "live-sessions.cloud-obs-start: plan", { user_id: userId });
    return { ok: false, reason: "failed" };
  }

  if (!deps.signingConfigured()) {
    if (!reportedNotConfigured) {
      reportedNotConfigured = true;
      reportError(new Error("NODE_TOKEN_SIGNING_JWK is not set: the phone can't start Cloud OBS"), "live-sessions.cloud-obs-start");
    }
    return { ok: false, reason: "not_configured" };
  }
  const node = Array.isArray(instance.obs_nodes) ? instance.obs_nodes[0] : instance.obs_nodes;
  const apiUrl = node?.api_url;
  if (!apiUrl) {
    reportError(new Error("cloud obs node has no api_url"), "live-sessions.cloud-obs-start", { instance_id: instance.id });
    return { ok: false, reason: "failed" };
  }

  let token: string;
  try {
    token = await deps.sign({ nodeId: instance.node_id, userId, scope: "instances:control", instanceId: instance.id, role: "user" });
  } catch (err) {
    reportError(err, "live-sessions.cloud-obs-start: sign", { user_id: userId });
    return { ok: false, reason: "not_configured" };
  }

  const context = { user_id: userId, instance_id: instance.id };
  void deps
    .fetch(`${apiUrl.replace(/\/+$/, "")}/instances/${instance.id}/start`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(NODE_START_TIMEOUT_MS),
    })
    .then((res) => {
      if (!res.ok) reportError(new Error(`cloud obs node start failed (${res.status})`), "live-sessions.cloud-obs-start: node", context);
    })
    // Only the error's name: a fetch error message may carry the request.
    .catch((err: unknown) => {
      reportError(new Error(`cloud obs node start failed (${(err as Error)?.name ?? "error"})`), "live-sessions.cloud-obs-start: node", context);
    });
  return { ok: true, state: "starting", accepted: true };
}
