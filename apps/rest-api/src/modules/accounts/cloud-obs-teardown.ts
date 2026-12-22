import { destroyInstancesOnNodes } from "@repo/node-token/teardown";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { listUserInstanceNodes } from "@repo/supabase/queries/obs-nodes/instances";

/**
 * Destroys every Cloud OBS instance of a user on its node: container, local
 * config and the instance's S3 folders (GDPR erasure, F19). Runs before
 * delete_user_data, because the node needs the instance row to reach storage.
 * Never throws: a node that is down must not block the deletion. Whatever is
 * left is removed by the nightly sweeps (modules/obs-nodes/storage-sweeper.ts here, the
 * container sweep on the node).
 */
export async function destroyUserCloudObsInstances(userId: string): Promise<void> {
  let instances: Awaited<ReturnType<typeof listUserInstanceNodes>>;
  try {
    instances = await listUserInstanceNodes(supabase, userId);
  } catch (error) {
    reportError(error, "accounts.cloud-obs-teardown", { userId });
    return;
  }
  if (instances.length === 0) return;

  const failures = await destroyInstancesOnNodes(instances, userId);
  for (const failure of failures) {
    reportError(new Error(`Cloud OBS instance not destroyed: ${failure.reason}`), "accounts.cloud-obs-teardown", {
      userId,
      instanceId: failure.instanceId,
    });
  }
}
