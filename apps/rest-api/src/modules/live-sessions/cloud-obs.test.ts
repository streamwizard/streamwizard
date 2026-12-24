import { afterEach, beforeEach, describe, expect, mock, setSystemTime, test } from "bun:test";
import {
  answers,
  depsFor,
  fails,
  instance,
  page,
  reports,
  resetCloudObs,
  sent,
  signed,
  TOKEN,
  USER,
} from "./cloud-obs.fixture";

mock.module("@repo/supabase", () => ({ supabase: {} }));
const { backgroundWork } = await import("@/lib/background-work");
const { cloudObsState, getCloudObsState, resetCloudObsLimits, startCloudObs } = await import("./cloud-obs");

// Each test has an hour of its own, so a report isn't held back by the one before it.
let hours = 0;
beforeEach(() => {
  resetCloudObs();
  resetCloudObsLimits();
  setSystemTime(new Date(Date.parse("2026-12-24T00:00:00Z") + ++hours * 61 * 60_000));
});
afterEach(() => void setSystemTime());

const refused = <Reason extends string>(reason: Reason) => ({ ok: false as const, reason });
const started = { ok: true, state: "starting", accepted: true } as const;

test("cloudObsState: the one that is furthest along counts", () => {
  expect(cloudObsState([])).toBe("none");
  expect(cloudObsState(["creating"])).toBe("starting");
  expect(cloudObsState(["running"])).toBe("running");
  expect(cloudObsState(["stopped", "error"])).toBe("off");
  expect(cloudObsState(["stopped", "running"])).toBe("running");
  expect(cloudObsState(["creating", "running"])).toBe("running");
  expect(cloudObsState(["error", "creating"])).toBe("starting");
});

test("getCloudObsState: of the user's own instances, and a failure isn't 'none'", async () => {
  const deps = depsFor([instance("a", "stopped"), instance("b", "running")], answers(200));
  expect(await getCloudObsState(USER, deps)).toEqual({ ok: true, state: "running" });
  expect(await getCloudObsState("someone-else", deps)).toEqual({ ok: true, state: "none" });
  expect(await getCloudObsState(USER, { ...deps, listInstances: fails })).toEqual(refused("failed"));
  expect(sent).toEqual([]);
});

describe("startCloudObs", () => {
  const stopped = [instance("a", "stopped")];

  test("starts the instance that was used last, with a token for just that", async () => {
    const instances = [
      instance("a", "stopped", { updatedAt: "2026-11-01T00:00:00Z" }),
      instance("b", "error", { updatedAt: "2026-12-01T00:00:00Z" }),
    ];
    expect(await startCloudObs(USER, depsFor(instances, answers(200)))).toEqual(started);
    expect(signed).toEqual([
      { nodeId: "node-b", userId: USER, scope: "instances:control", instanceId: "b", role: "user" },
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://b.example.test/instances/b/start");
    expect(sent[0]!.init).toMatchObject({
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}` },
      redirect: "error",
    });
  });

  test("doesn't ask a node when one runs or starts already", async () => {
    const running = depsFor([...stopped, instance("b", "running")], answers(200));
    expect(await startCloudObs(USER, running)).toEqual({ ok: true, state: "running", accepted: false });
    const starting = depsFor([...stopped, instance("b", "creating")], answers(200));
    expect(await startCloudObs(USER, starting)).toEqual({ ok: true, state: "starting", accepted: false });
    expect(sent).toEqual([]);
  });

  test("nor without an instance or without access", async () => {
    expect(await startCloudObs(USER, depsFor([], answers(200)))).toEqual(refused("no_instance"));
    const noAccess = depsFor(stopped, answers(200), { hasAccess: async () => false });
    expect(await startCloudObs(USER, noAccess)).toEqual(refused("plan_required"));
    expect(signed).toEqual([]);
    expect(sent).toEqual([]);
  });

  test("failed, not refused, when the database can't say", async () => {
    for (const broken of [{ listInstances: fails }, { hasAccess: fails }]) {
      expect(await startCloudObs(USER, depsFor(stopped, answers(200), broken))).toEqual(refused("failed"));
    }
    expect(sent).toEqual([]);
  });

  test("passes on a refusal the streamer can do something about, without a report", async () => {
    const start = (status: number, body: object) => startCloudObs(USER, depsFor(stopped, answers(status, body)));
    expect(await start(403, { code: "plan_required" })).toEqual(refused("plan_required"));
    expect(await start(409, { code: "stream_key_not_granted" })).toEqual(refused("stream_key_not_granted"));
    // The node's other 409: it is starting it for an earlier request.
    const busy = { error: "Instance operation already in progress" };
    expect(await start(409, busy)).toEqual({ ok: true, state: "starting", accepted: false });
    expect(reports).toEqual([]);
  });

  test.each([
    ["a 403 that isn't about the plan", answers(403, { error: "Forbidden" })],
    ["a 403 of something in front of the node", page(403)],
    ["a 409 of something in front of the node", page(409)],
  ])("failed, with a report, for %s", async (_name, node) => {
    expect(await startCloudObs(USER, depsFor(stopped, node))).toEqual(refused("failed"));
    expect(reports).toHaveLength(1);
  });

  test("failed, with one report, when the node fails or can't be reached", async () => {
    expect(await startCloudObs(USER, depsFor(stopped, answers(500)))).toEqual(refused("failed"));
    const down = () => Promise.reject(new TypeError(`fetch failed ${TOKEN}`));
    expect(await startCloudObs(USER, depsFor(stopped, down))).toEqual(refused("failed"));
    expect(await startCloudObs(USER, depsFor(stopped, down))).toEqual(refused("failed"));
    expect(reports.map(({ error }) => (error as Error).message)).toEqual([
      "cloud obs node, instances:control: it failed (500)",
      "cloud obs node, instances:control: no answer (TypeError)",
    ]);
    expect(Bun.inspect(reports, { depth: 10 })).not.toContain(TOKEN);
  });

  test("not_configured without a key to sign with, with one report and no word of the key", async () => {
    const noKey = depsFor(stopped, answers(200), { sign: async () => JSON.parse("SECRETKEY") as string });
    for (let i = 0; i < 2; i++) expect(await startCloudObs(USER, noKey)).toEqual(refused("not_configured"));
    expect(sent).toEqual([]);
    expect(reports).toHaveLength(1);
    expect(Bun.inspect(reports, { depth: 10 })).not.toContain("SECRETKEY");
  });

  test("answers while a slow node is still starting it, and keeps an eye on the rest", async () => {
    const node = Promise.withResolvers<Response>();
    expect(
      await startCloudObs(
        USER,
        depsFor(stopped, () => node.promise),
        1,
      ),
    ).toEqual(started);
    expect(backgroundWork.running()).toEqual([{ context: "live-sessions.cloud-obs-start", userId: USER }]);
    expect(reports).toEqual([]);
    node.resolve(new Response(null, { status: 500 }));
    while (backgroundWork.running().length > 0) await Promise.resolve();
    expect(reports).toHaveLength(1);
  });

  describe("a rest-api that stops", () => {
    const { stopping } = backgroundWork;
    let shutdown: AbortController;
    beforeEach(() => {
      shutdown = new AbortController();
      backgroundWork.stopping = shutdown.signal;
    });
    afterEach(() => {
      backgroundWork.stopping = stopping;
    });

    test("failed when it stops before the node was asked, so the app offers the button again", async () => {
      const listInstances = async () => {
        shutdown.abort();
        return stopped;
      };
      expect(await startCloudObs(USER, depsFor(stopped, answers(200), { listInstances }))).toEqual(refused("failed"));
      expect(sent).toEqual([]);
    });

    test("starting when the node had the call: it goes on by itself", async () => {
      const cutOff = () => {
        shutdown.abort();
        return Promise.reject(shutdown.signal.reason);
      };
      expect(await startCloudObs(USER, depsFor(stopped, cutOff))).toEqual(started);
      expect(sent).toHaveLength(1);
      expect(reports).toEqual([]);
    });
  });

  test("5 a minute", async () => {
    const deps = depsFor([instance("a", "running")], answers(200));
    for (let i = 0; i < 5; i++) expect((await startCloudObs(USER, deps)).ok).toBe(true);
    expect(await startCloudObs(USER, deps)).toEqual({ ok: false, reason: "rate_limited", retryAfterSeconds: 60 });
    expect(await startCloudObs("someone-else", deps)).toEqual(refused("no_instance"));
  });
});
