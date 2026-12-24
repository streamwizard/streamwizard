import { queryBackupDatastoreUsedPct, queryBackupVmAgeHours, queryBackupVmOnDiskBytes } from "@repo/metrics";
import { softReader } from "@/lib/soft-reader";

/** Chart series for /backups, from the points rest-api's backup poller writes.
 * Each series fails on its own: one broken query leaves the others drawn. */
export async function fetchBackupSeries(fluxRange = "24h", window = "1h") {
  const { soft, failed } = softReader("backup metrics");
  const [usedPct, vmAgeHours, vmOnDiskBytes] = await Promise.all([
    soft("used space", () => queryBackupDatastoreUsedPct(fluxRange, window), []),
    soft("backup age", () => queryBackupVmAgeHours(fluxRange, window), []),
    soft("size on disk", () => queryBackupVmOnDiskBytes(fluxRange, window), []),
  ]);
  return { usedPct, vmAgeHours, vmOnDiskBytes, incomplete: failed.length > 0 };
}

export type BackupSeries = Awaited<ReturnType<typeof fetchBackupSeries>>;
