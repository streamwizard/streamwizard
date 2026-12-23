import { supabase } from "@repo/supabase";
import { decryptToken } from "@repo/supabase/crypto";
import { getRunningInstanceWithNodeUrl } from "@repo/supabase/queries/obs-nodes/instances";
import { getNodeCommandKeyEncrypted } from "@repo/supabase/queries/obs-nodes/node-api-keys";
import { TtlCache } from "@repo/ttl-cache";
import { z } from "zod";

export type ObsCommand = { request: string; params?: Record<string, unknown> };

const ObsCommandResultSchema = z.object({
  ok: z.boolean(),
  response: z.unknown().optional(),
  error: z.string().optional(),
  /** OBS's own status when it refused the request; without one, no answer came and OBS may still have done it. */
  code: z.number().optional(),
});
const NodeAnswerSchema = z.object({ results: z.array(ObsCommandResultSchema) });

export type ObsCommandResult = z.infer<typeof ObsCommandResultSchema>;

/** The user has no Cloud OBS that is running right now. */
export class ObsNotRunningError extends Error {
  constructor() {
    super("no running OBS instance");
    this.name = "ObsNotRunningError";
  }
}

/** The node doesn't allow one of the requests: an older node can know fewer of them. Nothing was sent to OBS. */
export class ObsRequestNotAllowedError extends Error {
  constructor() {
    super("the node doesn't allow this OBS request");
    this.name = "ObsRequestNotAllowedError";
  }
}

type ResolvedInstance = {
  instanceId: string;
  apiUrl: string;
  /** The node's obs_command key (decrypted), the Bearer for its /obs route. Cached here so it is decrypted once per TTL. */
  commandKey: string;
};

const REQUEST_TIMEOUT_MS = 10_000;

/** The most requests the node takes in one batch. */
export const MAX_COMMANDS = 10;

// "No running instance" is not cached (negativeTtlMs 0): OBS that was just
// started must be reachable on the next attempt, not 30s later.
const cache = new TtlCache<ResolvedInstance>({ ttlMs: 30_000, negativeTtlMs: 0, maxEntries: 5000 });

async function loadInstance(userId: string): Promise<ResolvedInstance | null> {
  const { data, error } = await getRunningInstanceWithNodeUrl(supabase, userId);
  if (error) throw new Error(`obs_instances lookup failed: ${error.message}`);
  if (!data?.apiUrl || !data.node_id) return null;

  const enc = await getNodeCommandKeyEncrypted(supabase, data.node_id);
  if (!enc) throw new Error(`no obs_command key provisioned for node ${data.node_id}`);
  return {
    instanceId: data.id,
    apiUrl: data.apiUrl.replace(/\/$/, ""),
    commandKey: decryptToken(enc.key_ciphertext, enc.key_iv, enc.key_tag),
  };
}

async function resolveInstance(userId: string): Promise<ResolvedInstance> {
  const resolved = await cache.fetch(userId, () => loadInstance(userId));
  if (!resolved) throw new ObsNotRunningError();
  return resolved;
}

export function invalidateInstanceCache(userId: string): void {
  cache.delete(userId);
}

async function post(resolved: ResolvedInstance, commands: ObsCommand[]): Promise<ObsCommandResult[]> {
  const res = await fetch(`${resolved.apiUrl}/obs/instances/${resolved.instanceId}/command`, {
    method: "POST",
    headers: { authorization: `Bearer ${resolved.commandKey}`, "content-type": "application/json" },
    body: JSON.stringify({ commands }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  // The node knows best: unknown there, or not running.
  if (res.status === 404 || res.status === 409) throw new ObsNotRunningError();
  if (res.status === 400) throw new ObsRequestNotAllowedError();
  if (!res.ok) throw new Error(`obs command HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
  const answer = NodeAnswerSchema.parse(await res.json());
  if (answer.results.length !== commands.length) throw new Error("obs command: the node answered for another number of commands");
  return answer.results;
}

/**
 * Runs a command batch against the user's running Cloud OBS. Throws
 * ObsNotRunningError when there is none, ObsRequestNotAllowedError when the
 * node doesn't know a request, and another error when the node is unreachable; per-command OBS failures come back as ok:false. A stale cache
 * entry (instance moved or stopped since) gets one refresh and retry.
 */
export async function sendObsCommands(userId: string, commands: ObsCommand[]): Promise<ObsCommandResult[]> {
  const resolved = await resolveInstance(userId);
  try {
    return await post(resolved, commands);
  } catch (err) {
    invalidateInstanceCache(userId);
    const fresh = await resolveInstance(userId);
    if (fresh.instanceId === resolved.instanceId && fresh.apiUrl === resolved.apiUrl) throw err;
    return await post(fresh, commands);
  }
}
