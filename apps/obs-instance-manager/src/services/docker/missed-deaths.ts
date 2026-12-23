// Backstop for container deaths the live event stream didn't get into the
// database: rest-api was down when the die event came, or the event never
// arrived. Without it such a row stays "running" with no container behind it.
import { getCachedNodeInstances } from "@/services/cache/instance-cache";
import { handleContainerDeath } from "@/services/docker/container-death";
import { getContainerExit } from "@/services/docker/container-exit";
import { MISSED_DEATH_CHECK_INTERVAL_MS } from "@/utils/constants";
import { isInstanceLocked } from "@/utils/instance-lock";
import { log } from "@/utils/logger";
import type { Instance } from "@/types";

export function startMissedDeathCheck(): void {
  setInterval(() => {
    checkForMissedDeaths().catch((err) =>
      log("error", "check for missed container deaths failed", { error: (err as Error).message })
    );
  }, MISSED_DEATH_CHECK_INTERVAL_MS);
}

// The cached list is enough: this process's own changes drop it, and a stale
// row can't do harm, because the write matches on the container id.
export async function checkForMissedDeaths(): Promise<void> {
  const nodeInstances = await getCachedNodeInstances();
  await Promise.all(nodeInstances.map(checkInstance));
}

async function checkInstance(instance: Instance): Promise<void> {
  // Starting, stopping or being deleted: that operation writes the row itself.
  if (instance.status !== "running" || !instance.container_id || isInstanceLocked(instance.id)) return;

  try {
    const exit = await getContainerExit(instance.container_id);
    if (!exit) return;
    await handleContainerDeath(instance.container_id, exit);
  } catch (err) {
    log("error", "missed container death not synced, will retry", {
      instanceId: instance.id,
      containerId: instance.container_id,
      error: (err as Error).message,
    });
  }
}
