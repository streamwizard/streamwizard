import { signNodeToken } from "./index";

// Destroys a user's Cloud OBS instances on their nodes when the account goes
// (GDPR erasure, F19). The node's DELETE /instances/:id stops and removes the
// container, wipes the local config and the instance's S3 folders, then
// deletes the obs_instances row through rest-api; its admin route does the
// same. It needs that row (and the owner's user row) to still exist, so this
// runs before delete_user_data.
//
// Best-effort by design: a node that is down must not block an account
// deletion. What is left behind goes later, because it has no obs_instances
// row any more: the node's own sweep removes the container and its local
// config within about a day after it is back (obs-instance-manager's
// orphan-sweep.ts), and rest-api's storage sweep removes the S3 folders.

export interface InstanceOnNode {
  id: string;
  nodeId: string;
  /** The node's API base URL; null when the node row is gone. */
  apiUrl: string | null;
}

export interface TeardownFailure {
  instanceId: string;
  reason: string;
}

export interface TeardownOptions {
  fetch?: typeof fetch;
  /** Per request. Stopping a container can take a while. */
  timeoutMs?: number;
  /** Attempts per instance on a 5xx or network error. */
  attempts?: number;
  /** Set when an admin deletes someone else's account: web-admin's key signs only admin tokens. */
  adminUserId?: string;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_ATTEMPTS = 2;

async function destroyOne(
  instance: InstanceOnNode,
  userId: string,
  opts: Required<Omit<TeardownOptions, "adminUserId">> & Pick<TeardownOptions, "adminUserId">,
): Promise<TeardownFailure | null> {
  if (!instance.apiUrl) return { instanceId: instance.id, reason: "node has no api_url" };
  const { adminUserId } = opts;
  const url = `${instance.apiUrl.replace(/\/$/, "")}${adminUserId ? "/admin" : ""}/instances/${encodeURIComponent(instance.id)}`;

  let reason = "not attempted";
  for (let attempt = 0; attempt < opts.attempts; attempt++) {
    try {
      // A fresh token per attempt: each one is single-purpose and lives 60 seconds.
      const token = await signNodeToken({
        nodeId: instance.nodeId,
        instanceId: instance.id,
        ...(adminUserId
          ? { userId: adminUserId, scope: "admin:instances", role: "admin" }
          : { userId, scope: "instances:delete", role: "user" }),
      });
      const res = await opts.fetch(url, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
      // 404: the node no longer knows the instance, so there is nothing to delete there.
      if (res.ok || res.status === 404) return null;
      reason = `node answered ${res.status}`;
      // A 4xx won't change on a retry.
      if (res.status < 500) break;
    } catch (err) {
      reason = err instanceof Error ? err.message : "request failed";
      // Signing fails the same way every time (no key configured).
      if (reason.includes("NODE_TOKEN_SIGNING_JWK")) break;
    }
  }
  return { instanceId: instance.id, reason };
}

/** Deletes each instance on its node, in parallel. Never throws; returns the
 *  instances it couldn't delete so the caller can report them. */
export async function destroyInstancesOnNodes(
  instances: InstanceOnNode[],
  userId: string,
  options: TeardownOptions = {},
): Promise<TeardownFailure[]> {
  const opts = {
    fetch: options.fetch ?? fetch,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    attempts: options.attempts ?? DEFAULT_ATTEMPTS,
    adminUserId: options.adminUserId,
  };
  const results = await Promise.all(instances.map((instance) => destroyOne(instance, userId, opts)));
  return results.filter((r): r is TeardownFailure => r !== null);
}
