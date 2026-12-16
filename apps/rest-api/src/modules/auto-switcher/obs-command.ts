import { supabase } from "@repo/supabase";
import { decryptToken } from "@repo/supabase/crypto";
import { getRunningInstanceWithNodeUrl } from "@repo/supabase/queries/obs-nodes/instances";
import { getNodeCommandKeyEncrypted } from "@repo/supabase/queries/obs-nodes/node-api-keys";
import { TtlCache } from "@repo/ttl-cache";
import { z } from "zod";
import { readConfigRow } from "./configs";
import { obsCommandResultSchema, type ObsCommand, type ObsCommandResult } from "./schemas";

// Runs an allowlisted OBS command batch on a user's own running cloud OBS,
// through the node's /obs/instances/:id/command route with the node's
// obs_command key. The instance always comes from the user, never from the
// caller. The key lives only in memory here: it is never returned, thrown or
// logged.

/**
 * One deadline for the whole call, both sends included. Above the node's own
 * 5 s OBS connect timeout, so the node has answered (or given up) before we
 * do. An object so tests can shorten it.
 */
export const nodeCall = { deadlineMs: 7_000 };

/** Taken off the time left for the hop to the node and its answer back. */
export const BUDGET_MARGIN_MS = 250;
/** The most the node takes as `budget_ms`. */
const BUDGET_MAX_MS = 5_000;

/**
 * What the node may still spend (`budget_ms`, SWIRL-488): the time left of
 * our deadline less the hop, 1 to 5000 ms. The node runs nothing once it is
 * spent, so a switch never lands after we gave up. An old node ignores it.
 */
export function nodeBudgetMs(deadlineAt: number, now = Date.now()): number {
  return Math.min(BUDGET_MAX_MS, Math.max(1, Math.floor(deadlineAt - now - BUDGET_MARGIN_MS)));
}

/** A deadline: its abort signal and when it fires (epoch ms). */
interface Deadline {
  signal: AbortSignal;
  at: number;
}

interface Target {
  instanceId: string;
  apiUrl: string;
  commandKey: string;
}

export type ObsCommandOutcome =
  | { ok: true; results: ObsCommandResult[] }
  /** not_enabled: the switcher is off for this user (switcher calls only).
   *  obs_not_running: no running instance (or the node says so). obs_unreachable: the node can't
   *  reach OBS. node_busy: the batch waited too long in the node's queue and
   *  nothing ran (the node's 504), safe to retry. node_timeout / node_error:
   *  the node itself failed, and may still have run the batch. */
  | {
      ok: false;
      error: "not_enabled" | "obs_not_running" | "obs_unreachable" | "node_busy" | "node_timeout" | "node_error";
    };

type Refusal = Extract<ObsCommandOutcome, { ok: false }>;

// Instance and decrypted key per user, so a switch costs no Supabase reads.
// Bounded, and only found targets are kept: a user who just enabled the
// switcher or started OBS is reachable on the next call.
// A switched-off switcher can still send for up to 30 s (the cached target).
// `switcherOn`: the switcher's config was found enabled when this entry was
// stored. An entry loaded for a call that skips that check (the privacy
// scene) has false, so it never lets a switcher command through unchecked.
const targets = new TtlCache<Target & { switcherOn: boolean }>({ ttlMs: 30_000, maxEntries: 1_000 });

/** Test-only. */
export function resetObsTargets(): void {
  targets.deleteWhere(() => true);
}

async function loadTarget(userId: string): Promise<Target | Refusal> {
  const { data, error } = await getRunningInstanceWithNodeUrl(supabase, userId);
  if (error) throw new Error(`obs_instances lookup failed: ${error.message}`);
  if (!data?.apiUrl || !data.node_id) return { ok: false, error: "obs_not_running" };

  const enc = await getNodeCommandKeyEncrypted(supabase, data.node_id);
  if (!enc) throw new Error(`no obs_command key provisioned for node ${data.node_id}`);
  return {
    instanceId: data.id,
    apiUrl: data.apiUrl.replace(/\/$/, ""),
    commandKey: decryptToken(enc.key_ciphertext, enc.key_iv, enc.key_tag),
  };
}

async function resolveTarget(userId: string, forSwitcher: boolean): Promise<Target | Refusal> {
  const cached = targets.get(userId);
  if (cached && (cached.switcherOn || !forSwitcher)) return cached;
  if (forSwitcher && !(await readConfigRow(userId))?.enabled) return { ok: false, error: "not_enabled" };
  const loaded = cached ?? (await loadTarget(userId));
  if ("commandKey" in loaded) targets.set(userId, { ...loaded, switcherOn: forSwitcher });
  return loaded;
}

const nodeAnswerSchema = z.object({ results: z.array(obsCommandResultSchema) });

/** `resendable`: the node certainly did not run the batch, so another instance may. */
type Sent = { outcome: ObsCommandOutcome; resendable: boolean };

async function post(userId: string, target: Target, commands: ObsCommand[], { signal: deadline, at }: Deadline): Promise<Sent> {
  const fail = (error: Refusal["error"], resendable: boolean): Sent => ({ outcome: { ok: false, error }, resendable });
  let res: Response;
  try {
    res = await fetch(`${target.apiUrl}/obs/instances/${target.instanceId}/command`, {
      method: "POST",
      headers: { authorization: `Bearer ${target.commandKey}`, "content-type": "application/json" },
      body: JSON.stringify({ commands, budget_ms: nodeBudgetMs(at) }),
      signal: deadline,
    });
  } catch (err) {
    const { name, code } = err as { name?: string; code?: string };
    const timedOut = name === "TimeoutError" || deadline.aborted;
    console.warn(`[auto-switcher] obs command ${timedOut ? "timed out" : "failed"} user=${userId} instance=${target.instanceId}`);
    if (timedOut) return fail("node_timeout", false);
    // Refused: nothing reached the node. Anything else (a connection lost
    // after the request went out) may have run the batch.
    return fail("node_error", code === "ConnectionRefused" || code === "ECONNREFUSED");
  }

  if (res.ok) {
    const answer = nodeAnswerSchema.safeParse(await res.json().catch(() => null));
    if (answer.success && answer.data.results.length === commands.length) {
      return { outcome: { ok: true, results: answer.data.results }, resendable: false };
    }
    console.warn(`[auto-switcher] obs command: unreadable node answer user=${userId} instance=${target.instanceId}`);
    return fail("node_error", false);
  }

  // The node's error text is not passed on; the status says enough.
  console.warn(`[auto-switcher] obs command HTTP ${res.status} user=${userId} instance=${target.instanceId}`);
  if (res.status === 409 || res.status === 404) return fail("obs_not_running", true);
  if (res.status === 502) return fail("obs_unreachable", true);
  // The node's queue wait ran out before anything ran (SWIRL-488).
  if (res.status === 504) return fail("node_busy", true);
  return fail("node_error", false);
}

/**
 * Runs `commands` on the user's running OBS. Per-command OBS failures come
 * back inside `results` (ok:false with OBS's `code`); a failed call comes back
 * as one error. A failed call drops the cached instance. Only when the node
 * certainly did not run the batch (404, 409, 502, 504, connection refused) and the
 * user's instance has moved is it sent once more, inside the same deadline:
 * a timed-out or half-done batch is never sent twice.
 *
 * `forSwitcher` false skips the switcher's own enabled check (not_enabled):
 * for the privacy scene (SWIRL-441), which works with the switcher off.
 */
export async function runObsCommands(
  userId: string,
  commands: ObsCommand[],
  { forSwitcher = true }: { forSwitcher?: boolean } = {},
): Promise<ObsCommandOutcome> {
  const target = await resolveTarget(userId, forSwitcher);
  if (!("commandKey" in target)) return target;

  const deadline: Deadline = { signal: AbortSignal.timeout(nodeCall.deadlineMs), at: Date.now() + nodeCall.deadlineMs };
  const first = await post(userId, target, commands, deadline);
  if (first.outcome.ok) return first.outcome;

  targets.delete(userId);
  if (!first.resendable) return first.outcome;
  const fresh = await resolveTarget(userId, forSwitcher);
  if (!("commandKey" in fresh)) return fresh;
  if (fresh.instanceId === target.instanceId && fresh.apiUrl === target.apiUrl) return first.outcome;
  return (await post(userId, fresh, commands, deadline)).outcome;
}
