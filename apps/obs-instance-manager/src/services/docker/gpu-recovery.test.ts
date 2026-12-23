import { afterEach, beforeEach, expect, jest, mock, test } from "bun:test";
import type { Instance } from "@/types";

type Row = Pick<Instance, "id" | "node_id" | "user_id" | "status">;

let rows: Map<string, Row>;
let restarts: string[];
let events: { instanceId: string; event: string }[];
// Ids whose next lookups or restarts fail, with how many times.
let lookupFailures: Map<string, number>;
let restartFailures: Map<string, number>;

function failsNow(failures: Map<string, number>, id: string): boolean {
  const left = failures.get(id) ?? 0;
  failures.set(id, left - 1);
  return left > 0;
}

mock.module("@/clients/streamwizard-api/instances", () => ({
  getInstanceByIdAdmin: async (id: string) => {
    if (failsNow(lookupFailures, id)) throw new Error("rest-api down");
    return rows.get(id) ?? null;
  },
}));
mock.module("@/services/instances/instance-lifecycle", () => ({
  restartInstance: async (instance: Row) => {
    if (failsNow(restartFailures, instance.id)) throw new Error("start failed");
    restarts.push(instance.id);
    rows.set(instance.id, { ...instance, status: "running" });
  },
}));
mock.module("@/services/metrics/influx-metrics", () => ({
  trackInstanceEvent: (_node: string, instanceId: string, _user: string, event: string) =>
    events.push({ instanceId, event }),
}));

const { handleGpuXserverEvent, queueIfGpuCorrelated, resetGpuRecovery } = await import("./gpu-recovery");

const SECOND = 1000;

function gpuXserver(Action: "die" | "start"): Promise<void> {
  return handleGpuXserverEvent(
    JSON.stringify({ Action, timeNano: Date.now() * 1e6, Actor: { ID: "gpu", Attributes: { name: "gpu-xserver" } } }),
  );
}

function crashed(id: string): Row {
  const row: Row = { id, node_id: "n1", user_id: "u1", status: "error" };
  rows.set(id, row);
  return row;
}

// Moves the clock, letting the promises between timers settle.
async function advance(ms: number): Promise<void> {
  for (let done = 0; done < ms; done += SECOND) {
    jest.advanceTimersByTime(SECOND);
    for (let i = 0; i < 20; i++) await Promise.resolve();
  }
}

beforeEach(() => {
  jest.useFakeTimers();
  resetGpuRecovery();
  rows = new Map();
  restarts = [];
  events = [];
  lookupFailures = new Map();
  restartFailures = new Map();
});
afterEach(() => {
  jest.useRealTimers();
});

test("an instance that dies while gpu-xserver is down is resumed after the grace period", async () => {
  await gpuXserver("die");
  expect(queueIfGpuCorrelated(crashed("a"), Date.now())).toBe(true);
  await advance(2 * SECOND);
  await gpuXserver("start");

  await advance(24 * SECOND);
  expect(restarts).toEqual([]);
  await advance(2 * SECOND);
  expect(restarts).toEqual(["a"]);
  expect(events).toEqual([{ instanceId: "a", event: "auto_restarted" }]);
});

test("an instance that dies after gpu-xserver is already back is resumed too", async () => {
  await gpuXserver("die");
  await advance(1 * SECOND);
  await gpuXserver("start");
  await advance(5 * SECOND);
  expect(queueIfGpuCorrelated(crashed("a"), Date.now())).toBe(true);

  await advance(30 * SECOND);
  expect(restarts).toEqual(["a"]);
});

test("a crash that is only reported after the recovery pass gets a pass of its own", async () => {
  await gpuXserver("die");
  const diedAt = Date.now() + 3 * SECOND;
  await advance(1 * SECOND);
  await gpuXserver("start");
  await advance(60 * SECOND);

  expect(queueIfGpuCorrelated(crashed("a"), diedAt)).toBe(true);
  await advance(1 * SECOND);
  expect(restarts).toEqual(["a"]);
});

test("a crash outside the window is left alone", async () => {
  expect(queueIfGpuCorrelated(crashed("before"), Date.now())).toBe(false);
  await gpuXserver("die");
  await advance(1 * SECOND);
  await gpuXserver("start");
  await advance(15 * SECOND);
  expect(queueIfGpuCorrelated(crashed("late"), Date.now())).toBe(false);

  await advance(120 * SECOND);
  expect(restarts).toEqual([]);
});

test("a failed lookup doesn't stop the other instances and is tried again", async () => {
  lookupFailures.set("a", 1);
  await gpuXserver("die");
  for (const id of ["a", "b"]) queueIfGpuCorrelated(crashed(id), Date.now());
  await gpuXserver("start");

  await advance(30 * SECOND);
  expect(restarts).toEqual(["b"]);
  await advance(40 * SECOND);
  expect(restarts).toEqual(["b", "a"]);
  expect(events.map((e) => e.event)).toEqual(["auto_restarted", "auto_restarted"]);
});

test("an instance that keeps failing is given up with one restart_failed event", async () => {
  restartFailures.set("a", Number.POSITIVE_INFINITY);
  await gpuXserver("die");
  queueIfGpuCorrelated(crashed("a"), Date.now());
  await gpuXserver("start");

  await advance(600 * SECOND);
  expect(restarts).toEqual([]);
  expect(events).toEqual([{ instanceId: "a", event: "restart_failed" }]);
});

test("nothing is resumed while gpu-xserver is down again", async () => {
  await gpuXserver("die");
  queueIfGpuCorrelated(crashed("a"), Date.now());
  await gpuXserver("start");
  await advance(10 * SECOND);
  await gpuXserver("die");
  await advance(60 * SECOND);
  expect(restarts).toEqual([]);

  await gpuXserver("start");
  await advance(26 * SECOND);
  expect(restarts).toEqual(["a"]);
});

test("an instance that was stopped, deleted or started meanwhile is not resumed", async () => {
  await gpuXserver("die");
  for (const id of ["stopped", "deleted", "running"]) queueIfGpuCorrelated(crashed(id), Date.now());
  rows.set("stopped", { ...crashed("stopped"), status: "stopped" });
  rows.set("running", { ...crashed("running"), status: "running" });
  rows.delete("deleted");
  await gpuXserver("start");

  await advance(120 * SECOND);
  expect(restarts).toEqual([]);
  expect(events).toEqual([]);
});
