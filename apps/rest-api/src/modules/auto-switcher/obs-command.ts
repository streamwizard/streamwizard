import { ObsCommandError, type ObsCommandFailure, type ObsCommandResult, sendObsCommands } from "@repo/obs-command";
import { TtlCache } from "@repo/ttl-cache";
import { readConfigRow } from "./configs";
import type { ObsCommand } from "./schemas";

// The switcher's command batches: only for a user whose switcher is on, and
// only on that user's own running OBS. @repo/obs-command does the sending.

/**
 * The most time the node gets, a second send included. Above the node's own
 * 5 s, so it has answered (or given up) before we do. An object so tests can
 * shorten it.
 */
export const nodeCall = { deadlineMs: 7_000 };

export type ObsCommandOutcome =
  | { ok: true; results: ObsCommandResult[] }
  /** not_enabled: the switcher is off for this user. */
  | { ok: false; error: "not_enabled" | ObsCommandFailure };

// Users whose last batch went through, so a switch costs no Supabase read.
// A switched-off switcher can still send for up to 30 s.
const enabled = new TtlCache<true>({ ttlMs: 30_000, maxEntries: 1_000 });

/** Test-only. */
export function resetEnabledUsers(): void {
  enabled.clear();
}

export async function runObsCommands(userId: string, commands: ObsCommand[]): Promise<ObsCommandOutcome> {
  if (!enabled.get(userId) && !(await readConfigRow(userId))?.enabled) return { ok: false, error: "not_enabled" };
  try {
    const results = await sendObsCommands(userId, commands, { deadlineMs: nodeCall.deadlineMs });
    enabled.set(userId, true);
    return { ok: true, results };
  } catch (err) {
    enabled.delete(userId);
    if (!(err instanceof ObsCommandError)) throw err;
    if (err.reason !== "obs_not_running") console.warn(`[auto-switcher] ${err.message} user=${userId}`);
    return { ok: false, error: err.reason };
  }
}
