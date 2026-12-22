import { reportError } from "@repo/sentry";
import type { R2ObjectInfo } from "@repo/storage";
import { supabase } from "@repo/supabase";
import { obsInstanceExists, selectAllObsInstanceKeys } from "@repo/supabase/queries/obs-nodes/instances";
import { isGuid } from "@repo/schemas/ids";
import { env } from "@/env";
import { obsStorage } from "@/lib/obs-storage";

/**
 * Cloud OBS storage hygiene (GDPR erasure, F19). Each instance keeps its
 * config and media in obs-configs/<userId>/<instanceId>/ and
 * obs-media/<userId>/<instanceId>/. Deleting the instance on its node removes
 * them, but a node that was down during an account deletion, or an S3 wipe
 * that failed, leaves them behind with no obs_instances row. Nodes only get
 * keys scoped to their own instances, so the sweep runs here, with the
 * bucket key.
 *
 * Like the asset reconciler: a folder with any object newer than
 * ORPHAN_GRACE_MS is left alone (an instance being created writes its row
 * first, but the snapshot is taken before the listing), every orphan is
 * re-checked against the live table right before its delete, and one sweep
 * deletes at most MAX_ORPHANS_PER_SWEEP folders, so a bad snapshot stops at a
 * report instead of emptying the bucket.
 *
 * An orphan is judged by this environment's own database, so the sweep only
 * runs where OBS_STORAGE_SWEEP_ENABLED is "true": a deployment whose bucket
 * holds no other environment's instances.
 */

// Once a day: orphans only appear after a failed teardown, and nothing reads them.
const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const FIRST_SWEEP_DELAY_MS = 5 * 60 * 1000;

export const OBS_ROOT_PREFIXES = ["obs-configs/", "obs-media/"] as const;
export const ORPHAN_GRACE_MS = 60 * 60 * 1000;
export const MAX_ORPHANS_PER_SWEEP = 50;

export interface ObsStorageSweepResult {
  removedFolders: number;
  removedObjects: number;
}

export interface ObsStorageSweeperDeps {
  /** Every instance as "<userId>/<instanceId>". */
  selectInstanceKeys: () => Promise<Set<string>>;
  instanceExists: (instanceId: string, userId: string) => Promise<boolean>;
  listFolders: (prefix: string) => Promise<string[]>;
  listObjects: (prefix: string) => Promise<R2ObjectInfo[]>;
  deleteObject: (key: string) => Promise<void>;
  now?: () => number;
}

/** "obs-configs/<user>/<instance>/" → its ids, or null for anything else. */
function parseInstanceFolder(folder: string): { userId: string; instanceId: string } | null {
  const parts = folder.split("/");
  if (parts.length !== 4 || parts[3] !== "") return null;
  const [, userId, instanceId] = parts;
  if (!userId || !instanceId || !isGuid(userId) || !isGuid(instanceId)) return null;
  return { userId, instanceId };
}

export function createObsStorageSweeper(deps: ObsStorageSweeperDeps) {
  const now = deps.now ?? Date.now;
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<ObsStorageSweepResult> | null = null;

  async function reconcile(): Promise<ObsStorageSweepResult> {
    const startedAt = now();
    const known = await deps.selectInstanceKeys();
    let removedFolders = 0;
    let removedObjects = 0;

    for (const root of OBS_ROOT_PREFIXES) {
      for (const userFolder of await deps.listFolders(root)) {
        for (const folder of await deps.listFolders(userFolder)) {
          const ids = parseInstanceFolder(folder);
          // Anything not shaped like an instance folder isn't ours to judge.
          if (!ids || known.has(`${ids.userId}/${ids.instanceId}`)) continue;

          const objects = await deps.listObjects(folder);
          const newest = Math.max(0, ...objects.map((o) => o.lastModified?.getTime() ?? startedAt));
          if (startedAt - newest < ORPHAN_GRACE_MS) continue;
          if (await deps.instanceExists(ids.instanceId, ids.userId)) continue;

          if (removedFolders >= MAX_ORPHANS_PER_SWEEP) {
            reportError(
              new Error(`obs-storage-sweeper: orphan cap of ${MAX_ORPHANS_PER_SWEEP} hit, stopping this sweep`),
              "obs-storage-sweeper.orphan-cap",
            );
            return { removedFolders, removedObjects };
          }
          for (const obj of objects) await deps.deleteObject(obj.key);
          removedFolders += 1;
          removedObjects += objects.length;
        }
      }
    }
    return { removedFolders, removedObjects };
  }

  function sweep(): Promise<ObsStorageSweepResult> {
    if (inFlight) return inFlight;
    inFlight = reconcile().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  function start(): void {
    if (timer) return;
    const run = () =>
      sweep()
        .then((r) => {
          if (r.removedFolders) {
            console.log(`[obs-storage-sweeper] removed ${r.removedFolders} orphan folders (${r.removedObjects} objects)`);
          }
        })
        .catch((error) => reportError(error, "obs-storage-sweeper.sweep"));
    setTimeout(run, FIRST_SWEEP_DELAY_MS).unref?.();
    timer = setInterval(run, SWEEP_INTERVAL_MS);
    timer.unref?.();
  }

  function stop(): void {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { sweep, start, stop };
}

/** Null (off) unless OBS_STORAGE_SWEEP_ENABLED is "true". */
export const obsStorageSweeper =
  env.OBS_STORAGE_SWEEP_ENABLED === "true"
    ? createObsStorageSweeper({
        selectInstanceKeys: () => selectAllObsInstanceKeys(supabase),
        instanceExists: (instanceId, userId) => obsInstanceExists(supabase, instanceId, userId),
        listFolders: (prefix) => obsStorage.listFolders(prefix),
        listObjects: (prefix) => obsStorage.listPrefix(prefix),
        deleteObject: (key) => obsStorage.deleteObject(key),
      })
    : null;
