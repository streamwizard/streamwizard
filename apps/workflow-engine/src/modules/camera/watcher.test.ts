import { describe, expect, test } from "bun:test";
import type { Json } from "@repo/supabase";
import type { EventJob } from "@repo/workflows/queues";
import { averageKbps, hasVideo } from "./health";
import { createCameraWatcher, type StoredCamera } from "./watcher";

const USER = "33333333-3333-4333-8333-333333333333";
const [CONNECTED, LOST, BACK, LOW] = ["wf-connected", "wf-lost", "wf-back", "wf-low"];

type Trigger = { workflow_id: string; trigger_type: string; config: Json; version: number };
const trigger = (workflow_id: string, trigger_type: string, config: Json = {}): Trigger => ({ workflow_id, trigger_type, config, version: 1 });

function setup(options: { triggers?: Trigger[]; saved?: Map<string, StoredCamera>; startAt?: number; claims?: Set<string>; channel?: string | null; ended?: Map<string, number>; loads?: string[]; onQueue?: (job: EventJob) => void } = {}) {
  let clock = options.startAt ?? 1_800_000_000_000;
  const triggers = options.triggers ?? [
    trigger(CONNECTED, "camera.connected"),
    trigger(LOST, "camera.lost"),
    trigger(BACK, "camera.back"),
    trigger(LOW, "camera.bitrate_low"),
  ];
  const saved = options.saved ?? new Map<string, StoredCamera>();
  const jobs: EventJob[] = [];
  const jobIds: string[] = [];
  /** What fails the next time it is asked. "after queue": the job was added, but the answer got lost. */
  const failing = new Set<"channel" | "save" | "queue" | "after queue">();
  const failOnce = (what: "channel" | "save" | "queue" | "after queue") => {
    if (failing.delete(what)) throw new Error(`${what} is away`);
  };
  const watcher = createCameraWatcher({
    triggers: async (_user, type) => triggers.filter((t) => t.trigger_type === type),
    channelId: async () => {
      failOnce("channel");
      return options.channel === undefined ? "100" : options.channel;
    },
    load: async (_user, id) => (options.loads?.push(id), saved.get(id) ?? null),
    save: async (_user, id, camera) => {
      failOnce("save");
      saved.set(id, camera);
    },
    claim: async (moment) => {
      if (!options.claims) return true;
      if (options.claims.has(moment)) return false;
      options.claims.add(moment);
      return true;
    },
    queue: async (job, jobId) => {
      failOnce("queue");
      options.onQueue?.(job);
      jobs.push(job);
      jobIds.push(jobId);
      failOnce("after queue");
    },
    sessionEndedAt: async (id) => options.ended?.get(id) ?? null,
    cameraOfSession: async (id) => (id.startsWith("s") ? { id: "cam-1", label: "Phone" } : null),
    now: () => clock,
  });
  type Second = { kbps?: number; session?: string; camera?: string; extra?: Record<string, unknown> } | null;
  /** One second at a time: a sample (or none), then the tick. */
  async function run(seconds: number, sample: Second): Promise<void> {
    for (let i = 0; i < seconds; i++) {
      clock += 1000;
      if (sample) {
        const { kbps, session = "s1", camera = "cam-1", extra } = sample;
        await watcher.onStats(USER, { session_id: session, stream_key_id: camera, label: "Phone", ...(kbps === undefined ? {} : { kbps }), ...extra });
      }
      await watcher.tick();
    }
  }
  return { watcher, run, jobs, jobIds, failing, saved, told: () => jobs.map((job) => job.workflowId), clock: () => clock };
}

const GOOD = { kbps: 5000 };
const NOTHING = { kbps: 0 };

describe("camera watcher", () => {
  test("a camera that starts is connected once, aimed at its workflow", async () => {
    const h = setup();
    await h.run(30, GOOD);
    expect(h.told()).toEqual([CONNECTED]);
    expect(h.jobs[0]).toMatchObject({ userId: USER, test: false, event: { type: "camera.connected", provider: "streamwizard", broadcasterId: "100", data: { camera: "Phone" } } });
  });

  test("lost after its seconds, once per outage, then back with how long it was gone", async () => {
    const h = setup();
    await h.run(5, GOOD);
    await h.run(9, NOTHING);
    expect(h.told()).toEqual([CONNECTED]);
    await h.run(30, NOTHING);
    expect(h.told()).toEqual([CONNECTED, LOST]);
    await h.run(5, GOOD);
    expect(h.told()).toEqual([CONNECTED, LOST, BACK]);
    expect(h.jobs[2]?.event.data).toEqual({ camera: "Phone", awaySeconds: 40 });
    await h.run(15, NOTHING);
    expect(h.told()).toEqual([CONNECTED, LOST, BACK, LOST]);
  });

  test("a drop shorter than its seconds says nothing, and each workflow has its own", async () => {
    const h = setup({ triggers: [trigger("short", "camera.lost", { seconds: 5 }), trigger("long", "camera.lost", { seconds: 60 }), trigger(BACK, "camera.back")] });
    await h.run(5, GOOD);
    await h.run(7, NOTHING);
    await h.run(5, GOOD);
    expect(h.told()).toEqual(["short"]);
  });

  test("silence isn't proof: without samples nothing is lost", async () => {
    const h = setup();
    await h.run(5, GOOD);
    await h.run(120, null);
    await h.run(5, GOOD);
    expect(h.told()).toEqual([CONNECTED]);
  });

  test("a session that ended without us hearing it is lost too", async () => {
    const ended = new Map<string, number>();
    const h = setup({ triggers: [trigger(LOST, "camera.lost")], ended });
    await h.run(5, GOOD);
    ended.set("s1", h.clock() + 1000);
    await h.run(14, null);
    expect(h.told()).toEqual([]);
    await h.run(3, null);
    expect(h.told()).toEqual([LOST]);
  });

  test("a low bitrate that drops out and returns low is told once", async () => {
    const h = setup({ triggers: [trigger(LOW, "camera.bitrate_low", { kbps: 1500, seconds: 5 })] });
    for (let i = 0; i < 3; i++) {
      await h.run(20, { kbps: 500 });
      await h.run(3, NOTHING);
    }
    expect(h.told()).toEqual([LOW]);
  });

  test("the end of a session counts, also when it is the only sign; the end of an old session doesn't", async () => {
    const h = setup();
    await h.run(5, GOOD);
    await h.run(3, { ...GOOD, session: "s2" });
    await h.watcher.onSessionEnded(USER, "s1");
    await h.run(20, { ...GOOD, session: "s2" });
    expect(h.told()).toEqual([CONNECTED]);
    await h.watcher.onSessionEnded(USER, "s2");
    await h.run(12, null);
    expect(h.told()).toEqual([CONNECTED, LOST]);
    await h.run(1, { ...GOOD, session: "s3" });
    expect(h.told()).toEqual([CONNECTED, LOST, BACK]);
  });

  test("a session that ends after we were blind counts from its end, not from the last sample", async () => {
    const h = setup();
    await h.run(5, GOOD);
    await h.run(60, null);
    await h.watcher.onSessionEnded(USER, "s1");
    await h.run(3, null);
    await h.run(3, { ...GOOD, session: "s2" });
    expect(h.told()).toEqual([CONNECTED]);
  });

  test("gone for more than ten minutes, a camera connects anew", async () => {
    const h = setup();
    await h.run(5, GOOD);
    await h.run(700, NOTHING);
    await h.run(5, { ...GOOD, session: "s2" });
    expect(h.told()).toEqual([CONNECTED, LOST, CONNECTED]);
  });

  test("a low average is told once, and again only after the bitrate was good", async () => {
    const h = setup({ triggers: [trigger(LOW, "camera.bitrate_low", { kbps: 1500, seconds: 10 })] });
    await h.run(15, GOOD);
    await h.run(5, { kbps: 400 });
    expect(h.told()).toEqual([]);
    await h.run(30, { kbps: 400 });
    expect(h.jobs).toHaveLength(1);
    expect((h.jobs[0]?.event.data as { kbps: number }).kbps).toBeLessThan(1500);
    // Hovering just over the limit isn't recovered.
    await h.run(30, { kbps: 1600 });
    await h.run(30, { kbps: 1400 });
    expect(h.jobs).toHaveLength(1);
    await h.run(15, GOOD);
    await h.run(15, { kbps: 400 });
    expect(h.jobs).toHaveLength(2);
  });

  test("no video is lost, never low, and a new start gets time to build up", async () => {
    const h = setup({ triggers: [trigger(LOW, "camera.bitrate_low", { seconds: 10 })] });
    await h.run(6, { kbps: 300 });
    await h.run(30, NOTHING);
    await h.run(6, { kbps: 300 });
    expect(h.told()).toEqual([]);
  });

  test("after a restart a camera that is on isn't connected again, and one that was gone comes back", async () => {
    const before = setup();
    await before.run(5, GOOD);
    const on = setup({ saved: before.saved, startAt: before.clock() + 20_000 });
    await on.run(5, GOOD);
    expect(on.told()).toEqual([]);
    await on.run(3, NOTHING);
    const gone = setup({ saved: on.saved, startAt: on.clock() + 20_000 });
    await gone.run(5, GOOD);
    expect(gone.told()).toEqual([BACK]);
  });

  /** The engine stops and a new one starts `gap` seconds later, with only the stored copies. */
  const restarted = (before: ReturnType<typeof setup>, gap = 5, options: Parameters<typeof setup>[0] = {}) => setup({ saved: before.saved, startAt: before.clock() + gap * 1000, ...options });

  test("an outage goes on after a restart: lost at its time, once, and then back", async () => {
    const before = setup({ triggers: [trigger(LOST, "camera.lost", { seconds: 30 })] });
    await before.run(5, GOOD);
    await before.run(10, NOTHING);
    const after = restarted(before, 5, { triggers: [trigger(LOST, "camera.lost", { seconds: 30 }), trigger(BACK, "camera.back")] });
    await after.run(14, NOTHING);
    expect(after.told()).toEqual([]);
    await after.run(3, NOTHING);
    expect(after.told()).toEqual([LOST]);
    const again = restarted(after);
    await again.run(60, NOTHING);
    expect(again.told()).toEqual([]);
    await again.run(3, GOOD);
    expect(again.told()).toEqual([BACK]);
  });

  test("an outage that starts during a restart is told too", async () => {
    const before = setup();
    await before.run(5, GOOD);
    const after = restarted(before);
    await after.run(20, NOTHING);
    await after.run(3, GOOD);
    expect(after.told()).toEqual([LOST, BACK]);
    expect(after.jobs[0]?.event.data).toEqual({ camera: "Phone" });
  });

  test("after a longer gap the outage counts from the first sample, not from the last video we stored", async () => {
    const before = setup();
    await before.run(5, GOOD);
    const after = restarted(before, 60);
    await after.run(8, NOTHING);
    expect(after.told()).toEqual([]);
    await after.run(5, NOTHING);
    expect(after.told()).toEqual([LOST]);
  });

  test("a session that ends after a restart is an outage, also when it is the only sign", async () => {
    const before = setup();
    await before.run(5, GOOD);
    await before.run(2, { ...GOOD, session: "s2" });
    const old = restarted(before);
    await old.watcher.onSessionEnded(USER, "s1");
    await old.run(12, null);
    expect(old.told()).toEqual([]);
    const after = restarted(before);
    await after.watcher.onSessionEnded(USER, "s2");
    await after.watcher.onSessionEnded(USER, "unknown");
    await after.run(12, null);
    expect(after.told()).toEqual([LOST]);
  });

  test("the old session of a camera that reconnected before the restart is no outage", async () => {
    const before = setup();
    await before.run(5, GOOD);
    await before.run(2, { ...GOOD, session: "s2" });
    const after = restarted(before);
    await after.run(3, NOTHING);
    await after.run(3, { ...GOOD, session: "s2" });
    expect(after.told()).toEqual([]);
  });

  test("a camera that never had video, or was gone too long, stays unknown and isn't looked up every second", async () => {
    const loads: string[] = [];
    const h = setup({ loads });
    await h.run(120, NOTHING);
    expect(h.told()).toEqual([]);
    expect(loads.length).toBeLessThan(4);
    const before = setup();
    await before.run(5, GOOD);
    await before.run(3, NOTHING);
    const after = restarted(before, 700);
    await after.run(30, NOTHING);
    expect(after.told()).toEqual([]);
  });

  test("a low bitrate that was told isn't told again after a restart, until it recovered", async () => {
    const triggers = [trigger(LOW, "camera.bitrate_low", { kbps: 1500, seconds: 10 })];
    const before = setup({ triggers });
    await before.run(20, { kbps: 400 });
    expect(before.told()).toEqual([LOW]);
    const after = restarted(before, 5, { triggers });
    await after.run(30, { kbps: 400 });
    expect(after.told()).toEqual([]);
    await after.run(15, GOOD);
    const again = restarted(after, 5, { triggers });
    await again.run(15, { kbps: 400 });
    expect(again.told()).toEqual([LOW]);
  });

  test.each(["channel", "queue"] as const)("an outage that couldn't be told (%s) is told a second later, once", async (what) => {
    const h = setup({ triggers: [trigger(LOST, "camera.lost")] });
    await h.run(5, GOOD);
    await h.run(9, NOTHING);
    h.failing.add(what);
    await expect(h.run(1, NOTHING)).rejects.toThrow(`${what} is away`);
    expect(h.told()).toEqual([]);
    await h.run(1, NOTHING);
    expect(h.told()).toEqual([LOST]);
    await h.run(30, NOTHING);
    expect(h.told()).toEqual([LOST]);
  });

  test.each(["channel", "save", "queue"] as const)("a camera that connected or came back, but couldn't be told (%s), is told a second later, once", async (what) => {
    const h = setup({ triggers: [trigger(CONNECTED, "camera.connected"), trigger(BACK, "camera.back"), trigger("wf-back-2", "camera.back")] });
    h.failing.add(what);
    await expect(h.run(1, GOOD)).rejects.toThrow(`${what} is away`);
    await h.run(10, GOOD);
    expect(h.told()).toEqual([CONNECTED]);
    await h.run(20, NOTHING);
    h.failing.add(what);
    await expect(h.run(1, GOOD)).rejects.toThrow(`${what} is away`);
    await h.run(10, GOOD);
    expect(h.told()).toEqual([CONNECTED, BACK, "wf-back-2"]);
    expect(h.jobs[1]?.event.data).toEqual({ camera: "Phone", awaySeconds: 21 });
  });

  test("a short drop doesn't take the place of news that couldn't be told yet, a longer one does", async () => {
    const h = setup({ triggers: [trigger(CONNECTED, "camera.connected"), trigger(BACK, "camera.back")] });
    h.failing.add("queue");
    await expect(h.run(1, GOOD)).rejects.toThrow("queue is away");
    await h.run(2, NOTHING);
    await h.run(3, GOOD);
    expect(h.told()).toEqual([CONNECTED]);
    await h.run(3, NOTHING);
    h.failing.add("save");
    await expect(h.run(1, GOOD)).rejects.toThrow("save is away");
    await h.run(20, NOTHING);
    await h.run(3, GOOD);
    expect(h.told()).toEqual([CONNECTED, BACK]);
  });

  test("a return that only some workflows heard is told to the others, not again to the first", async () => {
    const queued: (string | undefined)[] = [];
    let fails = 1;
    const h = setup({
      triggers: [trigger(BACK, "camera.back"), trigger("wf-back-2", "camera.back")],
      onQueue: (job) => {
        if (job.workflowId === "wf-back-2" && fails-- > 0) throw new Error("the queue is away");
        queued.push(job.workflowId);
      },
    });
    await h.run(5, GOOD);
    await h.run(20, NOTHING);
    await expect(h.run(1, GOOD)).rejects.toThrow("the queue is away");
    await h.run(5, GOOD);
    expect(queued).toEqual([BACK, "wf-back-2"]);
  });

  test("an outage told again because the answer got lost has the same job id, so it runs once", async () => {
    const h = setup({ triggers: [trigger(LOST, "camera.lost")] });
    await h.run(5, GOOD);
    await h.run(9, NOTHING);
    h.failing.add("after queue");
    await expect(h.run(1, NOTHING)).rejects.toThrow("after queue is away");
    await h.run(5, NOTHING);
    expect(h.jobIds).toHaveLength(2);
    expect(new Set(h.jobIds).size).toBe(1);
  });

  test("a low bitrate that couldn't be told is told with the next sample, once", async () => {
    const h = setup({ triggers: [trigger(LOW, "camera.bitrate_low", { kbps: 1500, seconds: 5 })] });
    await h.run(5, { kbps: 400 });
    h.failing.add("queue");
    await expect(h.run(10, { kbps: 400 })).rejects.toThrow("queue is away");
    expect(h.told()).toEqual([]);
    await h.run(20, { kbps: 400 });
    expect(h.told()).toEqual([LOW]);
  });

  test("two engines that see the same thing tell it once", async () => {
    const claims = new Set<string>();
    const [a, b] = [setup({ claims }), setup({ claims })];
    for (const h of [a, b]) {
      await h.run(5, GOOD);
      await h.run(12, NOTHING);
    }
    expect([...a.told(), ...b.told()]).toEqual([CONNECTED, LOST]);
  });

  test("two cameras are watched apart, and nothing is queued without a Twitch channel", async () => {
    const h = setup({ triggers: [trigger(LOST, "camera.lost")] });
    for (let i = 0; i < 15; i++) {
      await h.run(1, i < 3 ? GOOD : NOTHING);
      await h.run(1, { ...GOOD, camera: "cam-2", session: "s9" });
    }
    expect(h.told()).toEqual([LOST]);
    const none = setup({ channel: null });
    await none.run(5, GOOD);
    expect(none.jobs).toEqual([]);
  });
});

test("hasVideo reads the bitrate, and the feed state where the ingest sends it", () => {
  expect(hasVideo({ kbps: 900 })).toBe(true);
  expect(hasVideo({ kbps: 0 })).toBe(false);
  expect(hasVideo({ kbps: 900, feed_state: "down" })).toBe(false);
  expect(hasVideo({ feed_state: "live" })).toBe(true);
  expect(hasVideo({})).toBeNull();
});

test("averageKbps needs the whole time, with at least half its samples", () => {
  const each = (count: number, from = 0) => Array.from({ length: count }, (_, i) => ({ at: (from + i) * 1000, kbps: 1000 + i }));
  expect(averageKbps(each(11), 10, 10_000)).toBeCloseTo(1005.5);
  expect(averageKbps(each(8, 3), 10, 10_000)).toBeNull();
  expect(averageKbps([{ at: 0, kbps: 1 }, { at: 9000, kbps: 1 }], 10, 10_000)).toBeNull();
});
