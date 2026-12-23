import { rename, rm } from "node:fs/promises";
import { log } from "@/utils/logger";
import { hasPulledConfig } from "./manifest";
import { instanceDir, localConfigDir, pathExists, setAsideDir } from "./paths";
import { clearStreamKey } from "./secrets";

// Whether the instance has a local OBS config that no pull finished: the start
// of one, or the blank dir Docker makes for a missing bind source. It may lack
// the user's files, so it must never be pushed or booted from. A dir with only
// media (an upload that landed after a stop) is not one.
export async function hasUnpulledConfig(instanceId: string): Promise<boolean> {
  return (await pathExists(localConfigDir(instanceId))) && !(await hasPulledConfig(instanceId));
}

// Moves such a dir out of the way instead of deleting it, in case OBS ran in it
// and the user changed something. Keeps the newest one per instance, until the
// instance is deleted (eraseLocalConfig). Returns whether there was one. Call
// it only when no container uses the dir.
export async function setAsideUnpulledConfig(instanceId: string): Promise<boolean> {
  if (!(await hasUnpulledConfig(instanceId))) return false;

  await clearStreamKey(instanceId).catch((e) =>
    log("warn", "failed to clear stream key before setting a config dir aside", {
      instanceId,
      error: (e as Error).message,
    })
  );
  const dir = setAsideDir(instanceId);
  await rm(dir, { recursive: true, force: true });
  await rename(instanceDir(instanceId), dir);
  log("warn", "local config didn't come from a finished pull, set aside instead of saved", { instanceId, dir });
  return true;
}
