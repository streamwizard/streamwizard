// A start somebody asked for: the user's and the admin's start routes. Recovery
// after a reboot or a crash calls restartInstance itself, because what it
// brings back had its place on this node already.
import { countActiveInstances } from "@/clients/streamwizard-api/instances";
import { refreshNode } from "@/services/cache/node-cache";
import { restartInstance } from "@/services/instances/instance-lifecycle";
import { NodeCapacityError, requireRoom } from "@/services/instances/node-capacity";
import { log } from "@/utils/logger";
import type { Instance } from "@/types";

/** Throws NodeCapacityError when the node is full, or when that can't be checked. */
export async function startInstance(instance: Instance): Promise<Instance> {
  // A stopped instance holds no place on the node, so others may have filled it.
  const [node, activeCount] = await Promise.all([refreshNode(), countActiveInstances()]).catch((err: unknown) => {
    log("warn", "capacity check failed, refusing start", { instanceId: instance.id, error: (err as Error).message });
    throw new NodeCapacityError("Couldn't check if there is room on this Cloud OBS server. Try again in a moment.", 503);
  });
  // A row left in "creating" is in that count itself.
  requireRoom(node, instance.status === "creating" ? activeCount - 1 : activeCount);
  return restartInstance(instance);
}
