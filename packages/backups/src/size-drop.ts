// Is the newest backup of a VM much smaller than usual? That catches an empty
// or partial backup that Proxmox still calls successful.
//
// The size is the snapshot's own `sizeBytes`: all it holds, before
// deduplication. Every PBS snapshot is a full one by that number. What a run
// uploaded is not used: that is only what changed since the run before.

import type { BackupThresholds } from "./thresholds";
import type { BackupSize, PbsSnapshot } from "./types";

const DAY = 24 * 3600;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/**
 * The newest finished backup of one VM next to the median of those in the days
 * before it. null when that can't be judged: no size on the newest one, or
 * fewer than `sizeMinEarlier` earlier ones to compare with.
 *
 * Left out of the median: another type (a VM that was a container before),
 * failed verification, no size, and empty ones. So a row of empty backups never
 * becomes the normal size.
 *
 * @param snapshots finished backups of one VM, newest first
 */
export function compareBackupSize(snapshots: PbsSnapshot[], t: BackupThresholds): BackupSize | null {
  const [newest, ...older] = snapshots;
  if (!newest || newest.sizeBytes === null) return null;
  const earlier = older.flatMap((s) =>
    s.type === newest.type && s.time >= newest.time - t.sizeWindowDays * DAY && s.verification !== "failed" && s.sizeBytes ? [s.sizeBytes] : [],
  );
  if (earlier.length < t.sizeMinEarlier) return null;
  const medianBytes = median(earlier);
  return { newestBytes: newest.sizeBytes, medianBytes, pctOfMedian: (newest.sizeBytes / medianBytes) * 100 };
}

/** Under `warnPct` of the median. Exactly that is fine, an empty backup never is. */
export function isSizeDrop(size: BackupSize, warnPct: number): boolean {
  return size.newestBytes === 0 || size.pctOfMedian < warnPct;
}

const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(2)} GiB`;

export function sizeDropText(size: BackupSize): string {
  // Rounded down, so just under the limit doesn't read as the limit.
  const pct = Math.floor(size.pctOfMedian * 10) / 10;
  return `newest backup is ${pct}% of its usual size (${gib(size.newestBytes)}, median ${gib(size.medianBytes)})`;
}
