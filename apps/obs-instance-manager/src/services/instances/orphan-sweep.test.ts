import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The orphan sweep removes the container and config dirs of an instance only
// after rest-api left it out of its list for a whole day, and keeps everything
// when the answer isn't clear (SW-821).

process.env.S3_ENDPOINT ??= "http://127.0.0.1:1";
process.env.NODE_ID ??= "test-node";
process.env.NODE_API_KEY ??= "test";
process.env.REST_API_URL ??= "http://127.0.0.1:1";
const BASE = await mkdtemp(join(tmpdir(), "orphan-sweep-"));
process.env.OBS_CONFIG_BASE = BASE;

const GONE = "11111111-2222-4333-8444-555555555555";
const NEIGHBOUR = "66666666-7777-4888-8999-000000000000";
const HOUR = 60 * 60 * 1000;
const START = Date.parse("2027-01-01T00:00:00.000Z");

let containers: Map<string, string>;
let answer: () => unknown;
const locked = new Set<string>();

mock.module("@/clients/docker", () => ({
  docker: {
    listContainers: async () => [
      { Id: "manager", Names: ["/obs-instance-manager"] },
      ...[...containers].map(([name, id]) => ({ Id: id, Names: [`/${name}`] })),
    ],
  },
  findContainerByName: async (name: string) => {
    const id = containers.get(name);
    return id ? { id, running: true } : null;
  },
  getContainerStatus: async () => "running",
  markApiStopping: () => {},
  clearApiStopping: () => {},
  stopContainer: async () => {},
  removeContainer: async (id: string) => {
    for (const [name, containerId] of containers) if (containerId === id) containers.delete(name);
  },
}));
mock.module("@/clients/streamwizard-api/instance-list", () => ({ listNodeInstances: async () => answer() }));
mock.module("@/clients/streamwizard-api/instances", () => ({
  deleteInstance: async () => {},
}));
mock.module("@/utils/instance-lock", () => ({
  isInstanceLocked: (id: string) => locked.has(id),
  withInstanceLock: (_id: string, fn: () => Promise<unknown>) => fn(),
}));

const { sweepOrphans } = await import("./orphan-sweep");

/** One sweep an hour, for this many hours. Returns what each removed. */
async function sweepFor(hours: number): Promise<string[]> {
  const removed: string[] = [];
  for (let hour = 0; hour <= hours; hour++) removed.push(...(await sweepOrphans(START + hour * HOUR)));
  return removed;
}

beforeEach(async () => {
  locked.clear();
  containers = new Map([
    [`obs-instance-${GONE}`, "c-gone"],
    [`obs-instance-${NEIGHBOUR}`, "c-neighbour"],
  ]);
  for (const entry of await readdir(BASE)) await rm(join(BASE, entry), { recursive: true });
  for (const dir of [GONE, `.set-aside-${GONE}`, NEIGHBOUR, "not-an-instance"]) {
    await mkdir(join(BASE, dir));
    await writeFile(join(BASE, dir, "scenes.json"), "{}");
  }
  // Both known: forgets what an earlier test saw missing.
  answer = () => [{ id: GONE }, { id: NEIGHBOUR }];
  await sweepOrphans(START);
  answer = () => [{ id: NEIGHBOUR }];
});

afterAll(() => rm(BASE, { recursive: true, force: true }));

test("removes the container and config of an instance that has been gone for a day, and nothing of its neighbour", async () => {
  expect(await sweepFor(23)).toEqual([]);
  expect(containers.size).toBe(2);

  expect(await sweepOrphans(START + 24 * HOUR)).toEqual([GONE]);
  expect([...containers.values()]).toEqual(["c-neighbour"]);
  expect((await readdir(BASE)).sort()).toEqual([NEIGHBOUR, "not-an-instance"].sort());
});

test("starts the day again when the instance is back in the list", async () => {
  await sweepFor(20);
  answer = () => [{ id: GONE }, { id: NEIGHBOUR }];
  await sweepOrphans(START + 21 * HOUR);
  answer = () => [{ id: NEIGHBOUR }];
  expect(await sweepOrphans(START + 22 * HOUR)).toEqual([]);
  expect(await sweepOrphans(START + 30 * HOUR)).toEqual([]);
  expect(containers.size).toBe(2);
});

test("removes nothing when rest-api can't answer, or answers with something else", async () => {
  await sweepFor(23);
  answer = () => {
    throw new Error("rest-api down");
  };
  await expect(sweepOrphans(START + 24 * HOUR)).rejects.toThrow("rest-api down");
  answer = () => "404 page not found";
  await expect(sweepOrphans(START + 25 * HOUR)).rejects.toThrow("no list of instances");
  expect(containers.size).toBe(2);
});

test("removes nothing when rest-api knows none of the instances here", async () => {
  answer = () => [];
  expect(await sweepFor(48)).toEqual([]);
  expect(containers.size).toBe(2);
  expect(await readdir(BASE)).toContain(GONE);
});

test("leaves an instance alone while something else works on it", async () => {
  locked.add(GONE);
  expect(await sweepFor(30)).toEqual([]);
  expect(containers.size).toBe(2);
});
