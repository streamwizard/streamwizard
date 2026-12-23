import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Real folders, measured with the real du; only the free space, the instance
// list and the stop are made up.

const BASE = await mkdtemp(join(tmpdir(), "disk-check-"));
process.env.OBS_CONFIG_BASE = BASE;
process.env.OBS_SETTINGS_LIMIT_MB = "2";
process.env.OBS_DISK_RESERVE_MB = "1000000000"; // more than any disk has free
afterAll(() => rm(BASE, { recursive: true, force: true }));

const MB = 1024 * 1024;
let rows: { id: string; user_id: string; node_id: string; status: string; container_id: string | null; storage_quota_mb: number }[] = [];
const stopped: string[] = [];
const locked = new Set<string>();
let stop: (id: string) => Promise<void>;
const events: unknown[][] = [];

mock.module("@/services/cache/instance-cache", () => ({ getCachedNodeInstances: async () => rows }));
mock.module("@/utils/instance-lock", () => ({ isInstanceLocked: (id: string) => locked.has(id) }));
mock.module("@/services/metrics/influx-metrics", () => ({ trackInstanceEvent: (...args: unknown[]) => events.push(args) }));
mock.module("@/services/instances/stop-instance", () => ({
  stopInstance: async ({ id }: { id: string }) => {
    await stop(id);
    stopped.push(id);
  },
}));

const { checkDisk, folderCount, resetDiskCheck } = await import("./disk-check");

/** A running instance (1 MB media quota, 2 MB for settings) with this much in its settings folder. */
async function running(id: string, mb: number) {
  const dir = join(BASE, id, "obs-studio");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "data"), new Uint8Array(mb * MB).fill(1));
  rows.push({ id, user_id: `owner-${id}`, node_id: "n", status: "running", container_id: `c-${id}`, storage_quota_mb: 1 });
  return dir;
}
const short = (mb: number) => async () => mb * MB;

beforeEach(async () => {
  for (const row of rows) await rm(join(BASE, row.id), { recursive: true, force: true });
  rows = [];
  stopped.length = 0;
  events.length = 0;
  locked.clear();
  stop = async () => {};
  resetDiskCheck();
});

test("a node with room stops nobody", async () => {
  await running("big", 6);
  expect(await checkDisk(short(0))).toEqual([]);
  expect(stopped).toEqual([]);
});

test("a node short of space stops the instance over its limit, the others keep running", async () => {
  await running("small", 1);
  await running("at-limit", 2);
  await running("big", 6);
  expect(await checkDisk(short(1))).toEqual(["big"]);
  expect(events).toEqual([["n", "big", "owner-big", "stopped", { reason: "disk_limit" }]]);
});

test("nobody is stopped when nobody is over the limit", async () => {
  await running("small", 1);
  expect(await checkDisk(short(500))).toEqual([]);
});

test("the biggest excess goes first, and no more than needed", async () => {
  await running("big", 6);
  await running("bigger", 9);
  expect(await checkDisk(short(5))).toEqual(["bigger"]);
  expect(await checkDisk(short(12))).toEqual(["bigger", "big"]);
});

test("while one is being stopped, its space counts as coming back", async () => {
  await running("big", 6);
  await running("bigger", 9);
  const stopCalled = Promise.withResolvers<void>();
  const saved = Promise.withResolvers<void>();
  stop = () => {
    stopCalled.resolve();
    return saved.promise;
  };
  const first = checkDisk(short(5));
  await stopCalled.promise;
  expect(await checkDisk(short(5))).toEqual([]);
  saved.resolve();
  expect(await first).toEqual(["bigger"]);
  expect(stopped).toEqual(["bigger"]);
});

test("one that is starting or stopping already is left alone, and a failed stop doesn't skip the rest", async () => {
  await running("busy", 9);
  await running("broken", 8);
  await running("big", 6);
  locked.add("busy");
  stop = async (id) => {
    if (id === "broken") throw new Error("docker said no");
  };
  expect(await checkDisk(short(12))).toEqual(["big"]);
});

test("counts what is on disk: no links, no holes", async () => {
  const dir = await running("small", 1);
  await writeFile(join(dir, "sparse"), "");
  await truncate(join(dir, "sparse"), 50 * MB);
  await running("big", 6);
  await symlink(join(BASE, "big"), join(dir, "link"));
  expect(await checkDisk(short(1))).toEqual(["big"]);
});

test("a folder that takes too long to count doesn't hide the others", async () => {
  const realDu = Bun.which("du");
  const bin = join(BASE, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "du"), `#!/bin/sh\ncase "$*" in */slow*) exec sleep 5 ;; esac\nexec ${realDu} "$@"\n`);
  await chmod(join(bin, "du"), 0o755);
  const { PATH } = process.env;
  process.env.PATH = `${bin}:${PATH}`;
  folderCount.timeoutS = 1;
  try {
    await running("slow", 6);
    await running("big", 6);
    expect(await checkDisk(short(1))).toEqual(["big"]);
  } finally {
    process.env.PATH = PATH;
    folderCount.timeoutS = 60;
  }
});

test("compares the node's own free space with the reserve", async () => {
  await running("big", 6);
  expect(await checkDisk()).toEqual(["big"]);
});
