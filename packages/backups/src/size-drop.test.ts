import { describe, expect, it } from "bun:test";
import { compareBackupSize, isSizeDrop, sizeDropText } from "./size-drop";
import { computeBackupOverview } from "./status";
import { BACKUP_THRESHOLDS } from "./thresholds";
import type { BackupPollData, PbsSnapshot } from "./types";

const NOW = new Date("2026-09-28T12:00:00Z");
const nowSec = NOW.getTime() / 1000;

/** One backup a day, newest first. */
const daily = (sizes: (number | null)[], over: Partial<PbsSnapshot> = {}): PbsSnapshot[] =>
  sizes.map((sizeBytes, day) => ({
    type: "vm",
    id: "100",
    time: nowSec - (day * 24 + 9) * 3600,
    sizeBytes,
    comment: "web",
    verification: "ok",
    protected: false,
    ...over,
  }));

const compare = (snapshots: PbsSnapshot[]) => compareBackupSize(snapshots, BACKUP_THRESHOLDS);
/** null: can't be judged. */
const drops = (snapshots: PbsSnapshot[]) => {
  const size = compare(snapshots);
  return size && isSizeDrop(size, BACKUP_THRESHOLDS.sizeDropWarnPct);
};

describe("backup size drop", () => {
  it("starts just under 50% of the median, not at 50%", () => {
    expect(drops(daily([500, 1000, 1000, 1000]))).toBe(false);
    expect(drops(daily([499, 1000, 1000, 1000]))).toBe(true);
    expect(drops(daily([5000, 1000, 1000, 1000]))).toBe(false);
  });

  it("leaves the newest backup out of its own median", () => {
    expect(compare(daily([0, 100, 200, 300, 400]))).toEqual({ newestBytes: 0, medianBytes: 250, pctOfMedian: 0 });
  });

  it("uses only the 7 days before the newest backup", () => {
    // Days 1 to 7 are in, day 8 and later are not.
    expect(compare(daily([100, 1, 1, 1, 1, 9, 9, 9, 9, 9]))?.medianBytes).toBe(1);
    const weekly = daily([100, 1000, 1000, 1000]).map((s, i) => ({ ...s, time: nowSec - i * 7 * 86_400 }));
    expect(drops(weekly)).toBeNull();
  });

  it("isn't judged before there are 3 earlier backups, also when it is empty", () => {
    expect(drops(daily([1]))).toBeNull();
    expect(drops(daily([1, 1000, 1000]))).toBeNull();
    expect(drops(daily([0, 1000, 1000]))).toBeNull();
    expect(drops([])).toBeNull();
  });

  it("calls an empty backup a drop, and never the normal size", () => {
    expect(drops(daily([0, 1000, 1000, 1000]))).toBe(true);
    expect(drops(daily([0, 0, 0, 0, 0, 1000, 1000, 1000]))).toBe(true);
    expect(isSizeDrop(compare(daily([0, 1000, 1000, 1000]))!, 0)).toBe(true);
  });

  it("doesn't take a missing size for a drop or for a size", () => {
    expect(drops(daily([null, 1000, 1000, 1000]))).toBeNull();
    expect(drops(daily([400, null, 1000, 1000]))).toBeNull();
    expect(compare(daily([400, null, 1000, 1000, 1000]))?.medianBytes).toBe(1000);
  });

  it("leaves failed backups and another type out of the median", () => {
    const [newest, ...good] = daily([400, 1000, 1000, 1000, 1, 1, 1]);
    const withBad = (over: Partial<PbsSnapshot>) => [newest!, ...good.map((s) => (s.sizeBytes === 1 ? { ...s, ...over } : s))];
    expect(compare(withBad({ verification: "failed" }))?.medianBytes).toBe(1000);
    expect(compare(withBad({ type: "ct" }))?.medianBytes).toBe(1000);
  });

  it("takes a lasting new size for normal once most backups have it", () => {
    expect(drops(daily([400, 400, 400, 400, 1000, 1000, 1000, 1000]))).toBe(true);
    expect(drops(daily([400, 400, 400, 400, 400, 1000, 1000, 1000]))).toBe(false);
  });

  it("doesn't round up to the limit", () => {
    expect(sizeDropText(compare(daily([4999, 10_000, 10_000, 10_000]))!)).toStartWith("newest backup is 49.9% of its usual size");
  });
});

describe("computeBackupOverview", () => {
  const health = { okAt: NOW.toISOString(), attemptAt: NOW.toISOString(), error: null, failingSince: null };
  const overview = (snapshots: PbsSnapshot[]) => {
    const poll: BackupPollData = {
      version: 1,
      datastore: "nas",
      namespace: "ours",
      pbs: { health, data: { datastore: null, snapshots, gc: null, verifyJobs: [], pruneJobs: [] } },
      pve: {},
    };
    return computeBackupOverview(poll, [], NOW).vms;
  };

  it("gives only the VM with the drop a warning", () => {
    const vms = overview([...daily([400, 1000, 1000, 1000]), ...daily([10, 10, 10, 10], { id: "108" })]);
    expect(vms.map((vm) => [vm.vmid, vm.status, vm.issues.map((i) => i.code)])).toEqual([
      [100, "warning", ["size_drop"]],
      [108, "ok", []],
    ]);
  });

  it("doesn't judge a backup that is still running", () => {
    const [running, ...done] = daily([0, 1000, 1000, 1000, 1000]);
    const vm = overview([{ ...running!, unfinished: true }, ...done])[0]!;
    expect(vm.size).toEqual({ newestBytes: 1000, medianBytes: 1000, pctOfMedian: 100 });
    expect(vm.issues.map((i) => i.code)).not.toContain("size_drop");
  });
});
