import { rename, rm } from "node:fs/promises";
import { debug, log } from "@/utils/logger";
import { deleteKeys, listObjects } from "@/services/storage/s3-objects";
import { instanceDir, pathExists, pullDir, removedDir, setAsideDir, s3MediaPrefix, s3Prefix } from "./paths";

export async function removeLocalConfig(instanceId: string): Promise<void> {
  const removed = removedDir(instanceId);
  await rm(removed, { recursive: true, force: true }); // from a removal that was cut off
  if (await pathExists(instanceDir(instanceId))) await rename(instanceDir(instanceId), removed);
  await rm(removed, { recursive: true, force: true });
  await rm(pullDir(instanceId), { recursive: true, force: true });
  debug("s3", `removed local config dir for instance ${instanceId}`);
}

// For a deleted instance: also what was set aside for it.
export async function eraseLocalConfig(instanceId: string): Promise<void> {
  await removeLocalConfig(instanceId);
  await rm(setAsideDir(instanceId), { recursive: true, force: true });
}

export async function removeS3Config(userId: string, instanceId: string): Promise<void> {
  for (const [what, prefix] of [
    ["config", s3Prefix(userId, instanceId)],
    ["media", s3MediaPrefix(userId, instanceId)],
  ] as const) {
    const keys = (await listObjects(prefix)).map((o) => o.key);
    if (keys.length === 0) {
      debug("s3", `no S3 ${what} to remove for instance ${instanceId}`);
      continue;
    }
    const deleted = await deleteKeys(keys);
    log("info", `obs ${what} removed from S3`, { userId, instanceId, files: deleted.length });
  }
}
