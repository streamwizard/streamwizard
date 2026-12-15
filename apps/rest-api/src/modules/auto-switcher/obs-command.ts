import { supabase } from "@repo/supabase";
import { decryptToken } from "@repo/supabase/crypto";
import { getRunningInstanceWithNodeUrl } from "@repo/supabase/queries/obs-nodes/instances";
import { getNodeCommandKeyEncrypted } from "@repo/supabase/queries/obs-nodes/node-api-keys";
import { z } from "zod";
import { readConfigRow } from "./configs";
import { obsCommandResultSchema, type ObsCommand, type ObsCommandResult } from "./schemas";

// Runs an allowlisted OBS command batch on a user's own running cloud OBS,
// through the node's /obs/instances/:id/command route with the node's
// obs_command key. The instance always comes from the user, never from the
// caller. The key lives only in memory here: it is never returned, thrown or
// logged.

/** The node must answer well inside the switcher's retry step (1 s, 2 s, ...).
 *  An object so tests can shorten it. */
export const nodeCall = { timeoutMs: 5_000 };
/** Instance and key per user, so a switch costs no Supabase reads. */
const TARGET_TTL_MS = 30_000;

interface Target {
  instanceId: string;
  apiUrl: string;
  commandKey: string;
  expiresAt: number;
}

export type ObsCommandOutcome =
  | { ok: true; results: ObsCommandResult[] }
  /** not_enabled: the switcher is off for this user. obs_not_running: no
   *  running instance (or the node says so). obs_unreachable: the node can't
   *  reach OBS. node_timeout / node_error: the node itself failed. */
  | { ok: false; error: "not_enabled" | "obs_not_running" | "obs_unreachable" | "node_timeout" | "node_error" };

type Refusal = Extract<ObsCommandOutcome, { ok: false }>;

// Only found targets are kept: a user who just enabled the switcher or
// started OBS must be reachable on the next call, not 30 s later.
const targets = new Map<string, Target>();

/** Test-only. */
export function resetObsTargets(): void {
  targets.clear();
}

async function loadTarget(userId: string, now: number): Promise<Target | Refusal> {
  const config = await readConfigRow(userId);
  if (!config?.enabled) return { ok: false, error: "not_enabled" };

  const { data, error } = await getRunningInstanceWithNodeUrl(supabase, userId);
  if (error) throw new Error(`obs_instances lookup failed: ${error.message}`);
  if (!data?.apiUrl || !data.node_id) return { ok: false, error: "obs_not_running" };

  const enc = await getNodeCommandKeyEncrypted(supabase, data.node_id);
  if (!enc) throw new Error(`no obs_command key provisioned for node ${data.node_id}`);
  return {
    instanceId: data.id,
    apiUrl: data.apiUrl.replace(/\/$/, ""),
    commandKey: decryptToken(enc.key_ciphertext, enc.key_iv, enc.key_tag),
    expiresAt: now + TARGET_TTL_MS,
  };
}

async function resolveTarget(userId: string, now: number): Promise<Target | Refusal> {
  const cached = targets.get(userId);
  if (cached && cached.expiresAt > now) return cached;
  targets.delete(userId);
  const loaded = await loadTarget(userId, now);
  if ("commandKey" in loaded) targets.set(userId, loaded);
  return loaded;
}

const nodeAnswerSchema = z.object({ results: z.array(obsCommandResultSchema) });

async function post(userId: string, target: Target, commands: ObsCommand[]): Promise<ObsCommandOutcome> {
  let res: Response;
  try {
    res = await fetch(`${target.apiUrl}/obs/instances/${target.instanceId}/command`, {
      method: "POST",
      headers: { authorization: `Bearer ${target.commandKey}`, "content-type": "application/json" },
      body: JSON.stringify({ commands }),
      signal: AbortSignal.timeout(nodeCall.timeoutMs),
    });
  } catch (err) {
    const timedOut = (err as Error).name === "TimeoutError";
    console.warn(`[auto-switcher] obs command ${timedOut ? "timed out" : "failed"} user=${userId} instance=${target.instanceId}`);
    return { ok: false, error: timedOut ? "node_timeout" : "node_error" };
  }

  if (res.ok) {
    const answer = nodeAnswerSchema.safeParse(await res.json().catch(() => null));
    if (answer.success && answer.data.results.length === commands.length) return { ok: true, results: answer.data.results };
    console.warn(`[auto-switcher] obs command: unreadable node answer user=${userId} instance=${target.instanceId}`);
    return { ok: false, error: "node_error" };
  }

  // The node's error text is not passed on; the status says enough.
  console.warn(`[auto-switcher] obs command HTTP ${res.status} user=${userId} instance=${target.instanceId}`);
  if (res.status === 409 || res.status === 404) return { ok: false, error: "obs_not_running" };
  if (res.status === 502) return { ok: false, error: "obs_unreachable" };
  return { ok: false, error: "node_error" };
}

/**
 * Runs `commands` on the user's running OBS. Per-command OBS failures come
 * back inside `results` (ok:false with OBS's `code`); a failed call comes back
 * as one error. A failed call drops the cached instance, and when the user's
 * instance has moved since, the batch is sent once more to the new one.
 */
export async function runObsCommands(userId: string, commands: ObsCommand[], now = Date.now()): Promise<ObsCommandOutcome> {
  const target = await resolveTarget(userId, now);
  if (!("commandKey" in target)) return target;

  const outcome = await post(userId, target, commands);
  if (outcome.ok) return outcome;

  targets.delete(userId);
  const fresh = await resolveTarget(userId, now);
  if (!("commandKey" in fresh)) return fresh;
  if (fresh.instanceId === target.instanceId && fresh.apiUrl === target.apiUrl) return outcome;
  return post(userId, fresh, commands);
}
