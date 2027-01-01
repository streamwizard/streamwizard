import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { BackupPollData } from "@repo/backups";
import type { EnvContext } from "../types";
import { NoDataError } from "./no-data";

let guests: { nodename: string; vmid: number; name: string; tags: string[] }[] = [];
// Keep every other export real: bun's module mocks are process-wide.
const metrics = await import("@repo/metrics");
mock.module("@repo/metrics", () => ({ ...metrics, queryLatestProxmoxGuests: async () => guests }));

const { backupRules, resetBackupRuleCache } = await import("./backup");

const NOW = new Date("2026-09-28T12:00:00Z");
const nowSec = NOW.getTime() / 1000;
const H = 3600;
const recent = new Date(NOW.getTime() - 60_000).toISOString();
const health = { okAt: recent, attemptAt: recent, error: null, failingSince: null };

function poll(): BackupPollData {
  const snap = (id: string, hoursAgo: number) => ({ type: "vm", id, time: nowSec - hoursAgo * H, sizeBytes: 1, comment: `vm-${id}`, verification: "ok" as const, protected: false });
  return {
    version: 1,
    datastore: "nas-backups",
    namespace: "streamwizard",
    pbs: {
      health,
      data: {
        datastore: { totalBytes: 100, usedBytes: 85, availBytes: 15 },
        snapshots: [snap("100", 9), snap("100", 33), snap("100", 57), snap("108", 30), snap("108", 54), snap("108", 78)],
        gc: { id: "nas-backups", kind: "gc", state: "error", stateText: "disk full", lastRunAt: nowSec - 5 * H, nextRunAt: null, schedule: null },
        verifyJobs: [],
        pruneJobs: [],
      },
    },
    pve: {
      pve1: {
        health: { okAt: new Date(NOW.getTime() - 40 * 60_000).toISOString(), attemptAt: recent, error: "timed out", failingSince: recent },
        data: {
          node: "pve1",
          jobs: [{ id: "backup-sw", enabled: true, schedule: "03:00", storage: "pbs-sw", selection: "list", pool: null, vmids: [100, 108] }],
          guests: [],
          failedRuns: [],
        },
      },
    },
  };
}

// Just enough of the Supabase client for the two reads the rules make.
function ctxWith(rows: { data: unknown }[], now: Date = NOW, onRead?: () => void): EnvContext {
  const chain = {
    select: () => chain,
    eq: () => chain,
    gte: () => chain,
    order: () => chain,
    limit: async () => ({ data: [], error: null }),
  };
  const supabase = {
    from: (table: string) =>
      table === "backup_poll_state"
        ? {
            select: async () => {
              onRead?.();
              return { data: rows, error: null };
            },
          }
        : chain,
  };
  return { env: "prod", now, supabase, registry: {}, probeResults: new Map() } as unknown as EnvContext;
}

const rule = (id: string) => backupRules({}).find((r) => r.id === id)!;

describe("backup rules", () => {
  beforeEach(() => {
    resetBackupRuleCache();
    guests = [];
  });

  test("stay quiet when monitoring isn't set up", async () => {
    const ctx = ctxWith([]);
    for (const r of backupRules({})) expect(await r.evaluate(ctx)).toEqual([]);
  });

  test("fire per VM on age, with tunable hours", async () => {
    const ctx = ctxWith([{ data: poll() }]);
    expect(await rule("backup.vm_stale").evaluate(ctx)).toEqual([
      { entityId: "108", severity: "warn", value: 30, message: "vm-108 (108): newest backup is 30 h old" },
    ]);
    const tighter = backupRules({ "backup.vm_stale": { warn: 8 } }).find((r) => r.id === "backup.vm_stale")!;
    expect((await tighter.evaluate(ctxWith([{ data: poll() }]))).map((b) => b.entityId)).toEqual(["108", "100"]);
  });

  test("warn about a VM in a backup job that has no backup at all", async () => {
    const withNewVm = poll();
    withNewVm.pve.pve1!.data!.jobs[0]!.vmids.push(120);
    expect(await rule("backup.vm_missing").evaluate(ctxWith([{ data: withNewVm }]))).toEqual([
      { entityId: "120", severity: "warn", message: "VM 120: No backups in PBS yet" },
    ]);
  });

  test("don't call every VM without a backup before PBS was read", async () => {
    const unread = poll();
    unread.pbs = { health: { ...health, okAt: null }, data: null };
    await expect(rule("backup.vm_missing").evaluate(ctxWith([{ data: unread }]))).rejects.toBeInstanceOf(NoDataError);
  });

  test("name our VMs that no backup job has, once switched on", async () => {
    guests = [
      { nodename: "pve1", vmid: 100, name: "web", tags: ["streamwizard"] },
      { nodename: "pve1", vmid: 130, name: "forgotten", tags: ["streamwizard"] },
      { nodename: "pve1", vmid: 131, name: "homelab", tags: [] },
      { nodename: "pve2", vmid: 100, name: "not polled", tags: ["streamwizard"] },
    ];
    const notInJob = rule("backup.vm_not_in_job");
    expect(notInJob.enabled).toBe(false);
    expect(await notInJob.evaluate(ctxWith([{ data: poll() }]))).toEqual([
      { entityId: "pve1:130", severity: "warn", message: "forgotten (pve1/130) is in no backup job" },
    ]);

    // Which VMs a pool holds isn't known.
    const pool = poll();
    pool.pve.pve1!.data!.jobs[0] = { ...pool.pve.pve1!.data!.jobs[0]!, selection: "pool", pool: "ours", vmids: [] };
    resetBackupRuleCache();
    expect(await notInJob.evaluate(ctxWith([{ data: pool }]))).toEqual([]);
  });

  test("warn when the newest backup is much smaller than that VM's own earlier ones", async () => {
    const sized = (sizes: Record<string, number[]>) => {
      const p = poll();
      const [example] = p.pbs.data!.snapshots;
      p.pbs.data!.snapshots = Object.entries(sizes).flatMap(([id, newestFirst]) =>
        newestFirst.map((gib, i) => ({ ...example!, id, comment: `vm-${id}`, time: nowSec - (9 + 24 * i) * H, sizeBytes: gib * 1024 ** 3 })),
      );
      return [{ data: p }];
    };
    const rows = sized({ "100": [4, 10, 10, 10], "108": [1, 1, 1, 1], "120": [5, 10, 10, 10], "130": [0, 10, 10, 10] });
    const breaches = await rule("backup.size_drop").evaluate(ctxWith(rows));
    expect(breaches).toEqual([
      { entityId: "100", severity: "warn", value: 40, message: "vm-100 (100): newest backup is 40% of its usual size (4.00 GiB, median 10.00 GiB)" },
      { entityId: "130", severity: "warn", value: 0, message: "vm-130 (130): newest backup is 0% of its usual size (0.00 GiB, median 10.00 GiB)" },
    ]);

    const looser = backupRules({ "backup.size_drop": { warn: 30 } }).find((r) => r.id === "backup.size_drop")!;
    expect((await looser.evaluate(ctxWith(rows))).map((b) => b.entityId)).toEqual(["130"]);
  });

  test("datastore usage, PBS jobs and unreachable hosts", async () => {
    const ctx = ctxWith([{ data: poll() }]);
    expect((await rule("backup.datastore_usage").evaluate(ctx))[0]).toMatchObject({ severity: "warn", entityId: "nas-backups" });
    expect((await rule("backup.pbs_jobs").evaluate(ctx))[0]).toMatchObject({ severity: "crit", entityId: "gc:nas-backups" });
    const unreachable = await rule("backup.source_unreachable").evaluate(ctx);
    expect(unreachable.map((b) => b.entityId)).toEqual(["pve1"]);
    expect(unreachable[0]!.message).toContain("timed out");
  });

  test("reuse the rows for 3 minutes", async () => {
    let reads = 0;
    const counting = (now: Date) => ctxWith([{ data: poll() }], now, () => reads++);
    const stale = rule("backup.vm_stale");
    await stale.evaluate(counting(NOW));
    const later = await stale.evaluate(counting(new Date(NOW.getTime() + 2 * 60_000)));
    expect(reads).toBe(1);
    expect(later[0]?.entityId).toBe("108");
    await stale.evaluate(counting(new Date(NOW.getTime() + 4 * 60_000)));
    expect(reads).toBe(2);
  });

  test("run only in prod by default", () => {
    for (const r of backupRules({})) expect(r.envs).toEqual(["prod"]);
  });
});
