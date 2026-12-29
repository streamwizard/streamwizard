// Removes what an instance left on this node after its row is gone: its
// container and its config dirs. A delete that can't reach the node (it was
// down while the user's account was deleted) leaves them here.
//
// Removing is final, so everything unclear keeps them. Only a full list from
// rest-api counts as an answer, an id has to be missing from every list for a
// day, and when rest-api knows none of several instances here the list is
// likelier wrong than they are.
import { readdir } from "node:fs/promises";
import { docker } from "@/clients/docker";
import { listNodeInstances } from "@/clients/streamwizard-api/instance-list";
import { destroyContainer } from "@/services/instances/destroy-instance";
import { eraseLocalConfig } from "@/services/storage/obs-config";
import { CONFIG_BASE, instanceIdFromConfigDir } from "@/services/storage/obs-config/paths";
import { ORPHAN_KEEP_MS, ORPHAN_SWEEP_INTERVAL_MS } from "@/utils/constants";
import { containerNameForInstance, instanceIdFromContainerName } from "@/utils/container-name";
import { isInstanceLocked, withInstanceLock } from "@/utils/instance-lock";
import { log } from "@/utils/logger";

/** When each id was first missing from rest-api's list. A restart starts the day again. */
const missingSince = new Map<string, number>();

export function startOrphanSweep(): void {
  setInterval(() => {
    sweepOrphans().catch((err) => log("error", "orphan sweep failed", { error: (err as Error).message }));
  }, ORPHAN_SWEEP_INTERVAL_MS);
}

/** Every instance that has a container or a config dir on this node. */
async function localInstanceIds(): Promise<string[]> {
  const [containers, dirs] = await Promise.all([
    docker.listContainers({ all: true, filters: { name: ["obs-instance-"] } }),
    readdir(CONFIG_BASE),
  ]);
  const ids = [
    ...containers.flatMap((c) => (c.Names ?? []).map(instanceIdFromContainerName)),
    ...dirs.map(instanceIdFromConfigDir),
  ];
  return [...new Set(ids.filter((id) => id !== null))];
}

export async function sweepOrphans(now = Date.now()): Promise<string[]> {
  // What is here first: an instance's row is older than anything it has on disk.
  const local = await localInstanceIds();
  const rows: unknown = await listNodeInstances();
  if (!Array.isArray(rows)) throw new Error("rest-api gave no list of instances");
  const known = new Set(rows.map((row: { id: string }) => row.id));

  const missing = local.filter((id) => !known.has(id));
  for (const id of missingSince.keys()) if (!missing.includes(id)) missingSince.delete(id);
  for (const id of missing) if (!missingSince.has(id)) missingSince.set(id, now);

  if (missing.length > 1 && missing.length === local.length) {
    log("error", "rest-api knows none of the instances on this node, nothing removed", { instanceIds: missing });
    return [];
  }

  const removed: string[] = [];
  for (const id of missing) {
    const containerName = containerNameForInstance(id);
    if (!containerName || now - missingSince.get(id)! < ORPHAN_KEEP_MS || isInstanceLocked(id)) continue;
    try {
      await withInstanceLock(id, async () => {
        await destroyContainer({ id, container_name: containerName, container_id: null });
        await eraseLocalConfig(id);
      });
      missingSince.delete(id);
      removed.push(id);
      log("info", "removed what a deleted instance left on this node", { instanceId: id });
    } catch (err) {
      log("error", "failed to remove what a deleted instance left on this node", {
        instanceId: id,
        error: (err as Error).message,
      });
    }
  }
  return removed;
}
