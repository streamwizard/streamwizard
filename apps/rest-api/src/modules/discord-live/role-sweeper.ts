import { createIntervalJob } from "@/lib/interval-job";
import { reconcileLiveRoles, type ReconcileResult } from "@/modules/discord-live/role";

/**
 * Keeps the Discord live role honest between events. stream.online and
 * stream.offline do the real-time work; this pass catches what they miss
 * (a restart mid-stream, a role swapped in web-admin, an opt-out while
 * live) by diffing discord_live_roles against broadcaster_live_status.
 * Discord is only called for the differences.
 */
const SWEEP_INTERVAL_MS = 10 * 60 * 1000;

/** Let the process settle before the first pass; every restart runs one. */
const FIRST_SWEEP_DELAY_MS = 30 * 1000;

export interface LiveRoleSweeperDeps {
  reconcile: () => Promise<ReconcileResult>;
}

export function createLiveRoleSweeper(deps: LiveRoleSweeperDeps) {
  const job = createIntervalJob({
    name: "discord-live-role",
    firstDelayMs: FIRST_SWEEP_DELAY_MS,
    intervalMs: SWEEP_INTERVAL_MS,
    pass: deps.reconcile,
    onDone: (r) => {
      if (r.granted || r.revoked || r.moved || r.failed) {
        console.log(`[discord-live-role] granted ${r.granted}, revoked ${r.revoked}, moved ${r.moved}, failed ${r.failed}`);
      }
    },
    errorContext: "discord-live-role: sweep",
  });

  return { ...job, sweep: job.run };
}

export const liveRoleSweeper = createLiveRoleSweeper({ reconcile: reconcileLiveRoles });
