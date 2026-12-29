// Deaths of instance containers, from Docker (events or inspect) to the row,
// against an in-memory Docker and rest-api.
import { afterEach, beforeEach, expect, jest, mock, spyOn, test } from "bun:test";
import { PassThrough } from "node:stream";
import type { Instance } from "@/types";

process.env.S3_ENDPOINT ??= "http://127.0.0.1:1";
process.env.NODE_ID ??= "test-node";
process.env.NODE_API_KEY ??= "test";
delete process.env.REST_API_URL; // skips the reconcile report POST

type Row = Pick<Instance, "id" | "node_id" | "user_id" | "container_id" | "container_name" | "status">;
interface FakeContainer {
  running: boolean;
  exitCode?: number;
  startedAt?: number;
  finishedAt?: number;
}

const SECOND = 1000;
const ID = "11111111-2222-4333-8444-555555555555";
const NAME = `obs-instance-${ID}`;

let row: Row;
let containers: Map<string, FakeContainer>;
let restApiDown: boolean;
let restartFails: boolean;
let streams: { stream: PassThrough; since: number }[];
let events: { event: string; exitCode?: number }[];
let restarts: { status: string; at: number }[];
let persisted: string[];
let adopted: string[];

function restApi(): void {
  if (restApiDown) throw new Error("rest-api down");
}

mock.module("@/clients/docker", () => ({
  docker: {
    getEvents: (opts: { since: number }, cb: (err: Error | null, stream: PassThrough) => void) => {
      const stream = new PassThrough();
      streams.push({ stream, since: opts.since });
      cb(null, stream);
    },
    listContainers: async () => [],
    listNetworks: async () => [],
    getContainer: (id: string) => ({
      inspect: async () => {
        const c = containers.get(id);
        if (!c) throw Object.assign(new Error("no such container"), { statusCode: 404 });
        return {
          State: {
            Running: c.running,
            ExitCode: c.exitCode ?? 0,
            StartedAt: new Date(c.startedAt ?? 0).toISOString(),
            FinishedAt: new Date(c.finishedAt ?? 0).toISOString(),
          },
        };
      },
    }),
  },
  isApiStopping: () => false,
  getContainerStatus: async (id: string) => {
    const c = containers.get(id);
    if (!c) return "not_found";
    return c.running ? "running" : "stopped";
  },
}));
mock.module("@/clients/streamwizard-api/instances", () => ({
  getInstanceByIdAdmin: async (id: string) => {
    restApi();
    return id === row.id ? { ...row } : null;
  },
  updateInstance: async (_id: string, patch: Partial<Row>) => {
    restApi();
    row = { ...row, ...patch };
    return row;
  },
  updateInstanceByContainerId: async (containerId: string, patch: Partial<Row>) => {
    restApi();
    if (row.container_id !== containerId) return null;
    row = { ...row, ...patch };
    return { ...row };
  },
}));
mock.module("@/clients/streamwizard-api/events", () => ({ broadcastLifecycle: () => {} }));
mock.module("@/clients/streamwizard-api/nodes", () => ({ postReconcileReport: async () => {} }));
mock.module("@/services/cache/instance-cache", () => ({
  refreshNodeInstances: async () => [{ ...row }],
  getCachedNodeInstances: async () => [{ ...row }],
}));
mock.module("@/services/instances/instance-lifecycle", () => ({
  restartInstance: async (instance: Row) => {
    restarts.push({ status: instance.status, at: Date.now() });
    if (restartFails) throw new Error("no passwords");
    row = { ...row, status: "running", container_id: "new" };
    containers.set("new", { running: true });
  },
}));
mock.module("@/services/metrics/influx-metrics", () => ({
  trackInstanceEvent: (_n: string, _i: string, _u: string, event: string, meta?: { exitCode?: number }) =>
    events.push({ event, exitCode: meta?.exitCode }),
}));
mock.module("@/services/obs/obs-event-listener", () => ({ attachInstance: () => {}, detachInstance: () => {} }));
mock.module("@/services/storage/obs-config", () => ({
  persistAndRemoveLocalConfig: async (_user: string, id: string) => persisted.push(id),
}));
mock.module("@/services/docker/adopt", () => ({
  adoptOrRemoveContainer: async (_instance: Row, containerId: string) => {
    if (row.container_id) return "skipped";
    adopted.push(containerId);
    row = { ...row, container_id: containerId, status: "running" };
    return "adopted";
  },
}));

const { startEventListener } = await import("./event-listener");
const { checkForMissedDeaths } = await import("./missed-deaths");
const { reconcileContainers } = await import("./reconcile");
const { resetGpuRecovery } = await import("./gpu-recovery");
const { withInstanceLock } = await import("@/utils/instance-lock");

function eventLine(Action: string, id: string, attributes: Record<string, string>): string {
  return `${JSON.stringify({ Action, timeNano: Date.now() * 1e6, Actor: { ID: id, Attributes: attributes } })}\n`;
}
const dieLine = (exitCode: string) => eventLine("die", "old", { name: NAME, exitCode, note: "é" });

// Lets promises and stream events settle. Not a timer: those are faked.
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => process.nextTick(resolve));
}

// Moves the clock, letting the promises between timers settle.
async function advance(ms: number): Promise<void> {
  for (let done = 0; done < ms; done += SECOND) {
    jest.advanceTimersByTime(SECOND);
    await settle();
  }
}

async function send(data: string | Buffer): Promise<void> {
  streams.at(-1)?.stream.write(data);
  await settle();
}

beforeEach(() => {
  jest.useFakeTimers();
  resetGpuRecovery();
  row = { id: ID, node_id: "n1", user_id: "u1", container_id: "old", container_name: NAME, status: "running" };
  containers = new Map([["old", { running: true }]]);
  restApiDown = false;
  restartFails = false;
  streams = [];
  events = [];
  restarts = [];
  persisted = [];
  adopted = [];
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

test("a die event split over chunks, inside a character, is handled once", async () => {
  startEventListener();
  const bytes = Buffer.from(dieLine("137"));
  const cut = bytes.indexOf(Buffer.from("é")) + 1;
  await send(bytes.subarray(0, cut));
  expect(events).toEqual([]);
  await send(bytes.subarray(cut));

  expect(row).toMatchObject({ status: "error", container_id: null });
  expect(events).toEqual([{ event: "crash", exitCode: 137 }]);
});

test("a crash is an error for Sentry, a normal stop isn't, and gpu-xserver's death is the one error for what it takes down", async () => {
  const errors = spyOn(console, "error").mockImplementation(() => {});
  const messages = () => errors.mock.calls.splice(0).map(([line]) => JSON.parse(String(line)).message);
  try {
    startEventListener();
    await send(dieLine("143"));
    expect(messages()).toEqual([]);

    row = { ...row, status: "running", container_id: "old" };
    await send(dieLine("139"));
    expect(messages()).toEqual(["instance crashed"]);

    row = { ...row, status: "running", container_id: "old" };
    await send(eventLine("die", "gpu", { name: "gpu-xserver" }));
    await send(dieLine("139"));
    expect(messages()).toEqual(["gpu-xserver died, instance crashes around it will be attributed to it"]);
  } finally {
    errors.mockRestore();
  }
});

test("an unreadable line doesn't stop the events after it", async () => {
  startEventListener();
  await send(`{"Action":\n${dieLine("143")}`);

  expect(row).toMatchObject({ status: "stopped", container_id: null });
});

test("a reconnect asks Docker for everything since the last event", async () => {
  // On a whole second: nanoseconds don't fit in a number, so some milliseconds come back one lower.
  jest.advanceTimersByTime(SECOND - (Date.now() % SECOND));
  const startedAt = Date.now();
  startEventListener();
  await advance(60 * SECOND);
  await send(eventLine("start", "x", { name: "something-else" }));
  await advance(60 * SECOND);
  streams[0]?.stream.end();
  await settle();
  await advance(5 * SECOND);

  expect(streams.map((s) => s.since)).toEqual([startedAt / 1000, startedAt / 1000 + 60]);
});

test("a death that couldn't be saved while rest-api was down is picked up by the check", async () => {
  startEventListener();
  containers.set("old", { running: false, exitCode: 137, finishedAt: Date.now() });
  restApiDown = true;
  await send(dieLine("137"));
  await checkForMissedDeaths();
  expect(row.status).toBe("running");

  restApiDown = false;
  const check = checkForMissedDeaths();
  await advance(16 * SECOND);
  await check;
  expect(row).toMatchObject({ status: "error", container_id: null });
  expect(events).toEqual([{ event: "crash", exitCode: 137 }]);
  expect(persisted).toEqual([ID]);
});

test("the check marks an instance whose container is gone as crashed", async () => {
  containers.clear();
  const check = checkForMissedDeaths();
  await advance(16 * SECOND);
  await check;

  expect(row).toMatchObject({ status: "error", container_id: null });
  expect(events).toEqual([{ event: "crash", exitCode: -1 }]);
});

test("the check leaves live, stopped and locked instances alone", async () => {
  await checkForMissedDeaths();

  containers.clear();
  await withInstanceLock(ID, checkForMissedDeaths);
  row.status = "stopped";
  await checkForMissedDeaths();

  expect(events).toEqual([]);
});

test("a late saved crash caused by gpu-xserver is still resumed", async () => {
  startEventListener();
  await send(eventLine("die", "gpu", { name: "gpu-xserver" }));
  await advance(1 * SECOND);
  await send(eventLine("start", "gpu", { name: "gpu-xserver" }));
  await advance(3 * SECOND);
  containers.set("old", { running: false, exitCode: 1, finishedAt: Date.now() });
  await advance(60 * SECOND);

  void checkForMissedDeaths();
  await advance(16 * SECOND);
  expect(row).toMatchObject({ status: "running", container_id: "new" });
  expect(events.map((e) => e.event)).toEqual(["crash", "auto_restarted"]);
  expect(persisted).toEqual([]);
});

test("a container that runs again after its death was saved is linked, not cleaned up", async () => {
  startEventListener();
  await send(dieLine("143"));
  expect(row.container_id).toBeNull();
  // Its start event was handled before the row was cleared, so it did nothing.
  await advance(16 * SECOND);

  expect(adopted).toEqual(["old"]);
  expect(persisted).toEqual([]);
});

// Boot-time reconcile: the container died while the manager was not running.
async function reconcile(): Promise<void> {
  const pass = reconcileContainers("n1");
  await advance(60 * SECOND);
  await pass;
}

test("after a node reboot an exited instance is resumed, once gpu-xserver has had time to start", async () => {
  const bootedAt = Date.now();
  containers.set("gpu-xserver", { running: true, startedAt: bootedAt - 5 * SECOND });
  containers.set("old", { running: false, exitCode: 143 });
  await reconcile();

  expect(restarts).toEqual([{ status: "running", at: bootedAt + 20 * SECOND }]);
  expect(row).toMatchObject({ status: "running", container_id: "new" });
  expect(events).toEqual([{ event: "auto_restarted", exitCode: undefined }]);
});

test("an instance that crashed while the manager was down is recorded as a crash and resumed", async () => {
  containers.set("old", { running: false, exitCode: 137 });
  await reconcile();

  expect(restarts).toHaveLength(1);
  expect(events).toEqual([
    { event: "crash", exitCode: 137 },
    { event: "auto_restarted", exitCode: undefined },
  ]);
});

test("an instance whose OBS was closed while the manager was down stays stopped", async () => {
  containers.set("old", { running: false, exitCode: 0 });
  await reconcile();

  expect(restarts).toEqual([]);
  expect(row.status).toBe("stopped");
  expect(events).toEqual([{ event: "stopped", exitCode: 0 }]);
});

test("an instance that can't be resumed ends in error, not running", async () => {
  containers.clear();
  restartFails = true;
  await reconcile();

  expect(row.status).toBe("error");
  expect(events).toEqual([{ event: "restart_failed", exitCode: undefined }]);
});
