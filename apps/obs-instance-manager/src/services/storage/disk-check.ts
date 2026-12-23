// Keeps one customer's files from filling the disk that every instance on the
// node shares. Each instance has room for its media quota plus its settings
// (OBS, browser storage). The manager measures the folders itself: the
// installer keeps /data on the node's own ext4 file system, where a limit per
// folder needs quotas that can only be turned on while it is unmounted. Over
// the limit is logged. Once the node runs short of space, the instances that
// are over it are stopped, the biggest excess first, until there is room again.
// The others keep running.
import { statfs } from "node:fs/promises";
import { stopInstance } from "@/services/instances/stop-instance";
import { getCachedNodeInstances } from "@/services/cache/instance-cache";
import { trackInstanceEvent } from "@/services/metrics/influx-metrics";
import { CONFIG_BASE, instanceDir } from "@/services/storage/obs-config/paths";
import { isInstanceLocked } from "@/utils/instance-lock";
import { DISK_CHECK_INTERVAL_MS, DISK_MEASURE_INTERVAL_MS, DISK_RESERVE_MB, OBS_SETTINGS_LIMIT_MB } from "@/utils/constants";
import { log } from "@/utils/logger";
import type { Instance } from "@/types";

const MB = 1024 * 1024;

export function startDiskCheck(): void {
  setInterval(() => {
    checkDisk().catch((err) => log("error", "disk check failed", { error: (err as Error).message }));
  }, DISK_CHECK_INTERVAL_MS);
}

/** How many bytes the node is short of its reserve; 0 or less when there is room. */
async function bytesShort(): Promise<number> {
  const fs = await statfs(CONFIG_BASE);
  const short = DISK_RESERVE_MB * MB - fs.bavail * fs.bsize;
  // Many small files can use up the inodes before the bytes. Not every file system counts them (files is 0).
  return fs.files > 0 && fs.ffree < fs.files * 0.05 ? Math.max(short, 1) : short;
}

/** Longest count of one folder. An object so tests can shorten it. */
export const folderCount = { timeoutS: 60 };

/** What a folder takes on disk; 0 when it is gone or takes too long to count. */
async function folderBytes(dir: string): Promise<number> {
  // du counts allocated blocks and follows no links.
  const { stdout, exitCode } = await Bun.$`timeout ${folderCount.timeoutS} du -s --block-size=1 -- ${dir}`.quiet().nothrow();
  if (exitCode === 124) log("warn", "instance folder takes too long to count, left out of the disk check", { dir });
  return Number.parseInt(stdout.toString(), 10) || 0;
}

interface OverLimit {
  instance: Instance;
  used: number;
  limit: number;
}

async function instancesOverLimit(): Promise<OverLimit[]> {
  const running = (await getCachedNodeInstances()).filter((i) => i.status === "running" && i.container_id);
  // Each folder has its own count, so a slow one doesn't hide the others.
  const measured = await Promise.all(
    running.map(async (instance) => ({
      instance,
      used: await folderBytes(instanceDir(instance.id)),
      limit: (instance.storage_quota_mb + OBS_SETTINGS_LIMIT_MB) * MB,
    })),
  );
  return measured
    .filter(({ used, limit }) => used > limit)
    .sort((a, b) => b.used - b.limit - (a.used - a.limit));
}

let measuredAt = 0;
let measuring = false;
/** Instances being stopped here, with the bytes that gives back. Saving a big folder to S3 can take minutes. */
const stopping = new Map<string, number>();

export function resetDiskCheck(): void {
  measuredAt = 0;
  stopping.clear();
}

/** One pass. Returns the instances it stopped. */
export async function checkDisk(shortage: () => Promise<number> = bytesShort): Promise<string[]> {
  if (measuring) return [];
  measuring = true;
  const stops: Promise<string | null>[] = [];
  try {
    let short = await shortage();
    for (const bytes of stopping.values()) short -= bytes;
    if (short <= 0 && Date.now() - measuredAt < DISK_MEASURE_INTERVAL_MS) return [];

    measuredAt = Date.now();
    for (const { instance, used, limit } of await instancesOverLimit()) {
      const id = instance.id;
      log("warn", "instance is over its disk limit", { instanceId: id, usedMb: Math.round(used / MB), limitMb: limit / MB });
      // Locked: it is already starting or stopping. The next pass looks again.
      if (short <= 0 || isInstanceLocked(id)) continue;
      short -= used;
      stopping.set(id, used);
      stops.push(stopForSpace(instance).finally(() => stopping.delete(id)));
    }
  } finally {
    measuring = false;
  }
  return (await Promise.all(stops)).filter((id) => id !== null);
}

async function stopForSpace(instance: Instance): Promise<string | null> {
  try {
    log("warn", "node is short of disk space, stopping an instance that is over its limit", { instanceId: instance.id });
    await stopInstance(instance);
    trackInstanceEvent(instance.node_id, instance.id, instance.user_id, "stopped", { reason: "disk_limit" });
    return instance.id;
  } catch (err) {
    log("error", "disk check failed to stop instance", { instanceId: instance.id, error: (err as Error).message });
    return null;
  }
}
