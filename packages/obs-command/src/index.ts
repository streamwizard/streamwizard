import {
  MAX_COMMANDS,
  NODE_DEADLINE_MS,
  type ObsCommand,
  obsCommandAnswerSchema,
  type ObsCommandBody,
  type ObsCommandResult,
} from "@repo/obs-node-contract/command";
import { supabase } from "@repo/supabase";
import { decryptToken } from "@repo/supabase/crypto";
import { getRunningInstanceWithNodeUrl } from "@repo/supabase/queries/obs-nodes/instances";
import { getNodeCommandKeyEncrypted } from "@repo/supabase/queries/obs-nodes/node-api-keys";
import { TtlCache } from "@repo/ttl-cache";

export { MAX_COMMANDS, type ObsCommand, type ObsCommandResult };

/** Taken off the time left for the hop to the node and its answer back. */
export const BUDGET_MARGIN_MS = 250;

/**
 * Why a batch got no results.
 * - `obs_not_running`: no running instance, or the node says so.
 * - `request_not_allowed`: an older node that doesn't know a request yet.
 * - `obs_unreachable`: the node runs, but can't reach OBS.
 * - `node_busy`: the time ran out in the node's queue, before anything ran.
 * - `node_timeout`, `node_error`: the node may still have run the batch.
 */
export type ObsCommandFailure =
  | "obs_not_running"
  | "request_not_allowed"
  | "obs_unreachable"
  | "node_busy"
  | "node_timeout"
  | "node_error";

/** The message never holds the node's own text or its key. */
export class ObsCommandError extends Error {
  override name = "ObsCommandError";
  constructor(
    readonly reason: ObsCommandFailure,
    message: string,
    /** False when it's certain that OBS got none of the batch, so sending it again is safe. */
    readonly mayHaveRun = reason === "node_timeout" || reason === "node_error",
  ) {
    super(message);
  }
}

/** The user has no Cloud OBS that is running right now. */
export class ObsNotRunningError extends ObsCommandError {
  override name = "ObsNotRunningError";
  constructor() {
    super("obs_not_running", "no running OBS instance");
  }
}

/** The node doesn't allow one of the requests: an older node can know fewer of them. Nothing was sent to OBS. */
export class ObsRequestNotAllowedError extends ObsCommandError {
  override name = "ObsRequestNotAllowedError";
  constructor() {
    super("request_not_allowed", "the node doesn't allow this OBS request");
  }
}

type Target = {
  instanceId: string;
  apiUrl: string;
  /** The node's obs_command key, decrypted. In memory only. */
  commandKey: string;
};

type Deadline = { signal: AbortSignal; at: number };

// A command costs no Supabase reads while this is warm. "No running instance"
// is not kept: OBS that was just started must be reachable on the next try.
const targets = new TtlCache<Target>({ ttlMs: 30_000, negativeTtlMs: 0, maxEntries: 5000 });

/** For tests. */
export function resetInstanceCache(): void {
  targets.deleteWhere(() => true);
}

async function loadTarget(userId: string): Promise<Target | null> {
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

async function resolveTarget(userId: string): Promise<Target> {
  const target = await targets.fetch(userId, () => loadTarget(userId));
  if (!target) throw new ObsNotRunningError();
  return target;
}

/**
 * What the node may still spend: the time left less the hop, 1 to 5000 ms. The
 * node runs nothing once it is spent, so a switch doesn't land after we gave
 * up. An older node ignores it.
 */
function nodeBudgetMs(deadlineAt: number): number {
  return Math.min(NODE_DEADLINE_MS, Math.max(1, Math.floor(deadlineAt - Date.now() - BUDGET_MARGIN_MS)));
}

async function post(target: Target, commands: ObsCommand[], deadline: Deadline): Promise<ObsCommandResult[]> {
  const body: ObsCommandBody = { commands, budget_ms: nodeBudgetMs(deadline.at) };
  const on = `(instance ${target.instanceId})`;
  let res: Response;
  let text: string;
  try {
    res = await fetch(`${target.apiUrl}/obs/instances/${target.instanceId}/command`, {
      method: "POST",
      headers: { authorization: `Bearer ${target.commandKey}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: deadline.signal,
    });
    text = await res.text();
  } catch (err) {
    if (deadline.signal.aborted) throw new ObsCommandError("node_timeout", `obs command timed out ${on}`);
    // Refused: nothing reached the node. Any other connection may have been lost after the request arrived.
    const { code } = err as { code?: string };
    const refused = code === "ConnectionRefused" || code === "ECONNREFUSED";
    throw new ObsCommandError("node_error", `obs command: connection ${refused ? "refused" : "lost"} ${on}`, !refused);
  }

  // The node knows best: unknown there, or not running.
  if (res.status === 404 || res.status === 409) throw new ObsNotRunningError();
  if (res.status === 400) throw new ObsRequestNotAllowedError();
  if (!res.ok) {
    const reason = res.status === 502 ? "obs_unreachable" : res.status === 504 ? "node_busy" : "node_error";
    throw new ObsCommandError(reason, `obs command HTTP ${res.status} ${on}`);
  }
  const results = readResults(text);
  if (results?.length !== commands.length) throw new ObsCommandError("node_error", `obs command: unreadable node answer ${on}`);
  return results;
}

function readResults(text: string): ObsCommandResult[] | undefined {
  try {
    return obsCommandAnswerSchema.safeParse(JSON.parse(text)).data?.results;
  } catch {
    return undefined;
  }
}

/**
 * Runs a command batch on the user's running Cloud OBS and returns one result
 * per command: a command OBS refused comes back as ok:false. Throws an
 * ObsCommandError when the batch as a whole got no results.
 *
 * `deadlineMs` is the most time the node gets, both sends included. The batch
 * is sent a second time only when it certainly didn't run and the user's OBS
 * has moved to another instance since.
 */
export async function sendObsCommands(
  userId: string,
  commands: ObsCommand[],
  { deadlineMs }: { deadlineMs: number },
): Promise<ObsCommandResult[]> {
  const target = await resolveTarget(userId);
  const deadline: Deadline = { signal: AbortSignal.timeout(deadlineMs), at: Date.now() + deadlineMs };
  try {
    return await post(target, commands, deadline);
  } catch (err) {
    targets.delete(userId);
    if (!(err instanceof ObsCommandError) || err.mayHaveRun) throw err;
    const fresh = await resolveTarget(userId);
    if (fresh.instanceId === target.instanceId && fresh.apiUrl === target.apiUrl) throw err;
    return await post(fresh, commands, deadline);
  }
}
