import { describe, expect, test } from "bun:test";
import { discordButtonClicked } from "@repo/workflows/catalog/discord-triggers";
import { twitchFollow, twitchRaid } from "@repo/workflows/catalog/twitch";
import { photoEvent } from "@repo/workflows/events/photo";
import type { NeutralEventOf } from "@repo/workflows/events/types";
import { type StepJob, StepJobSchema } from "@repo/workflows/queues";
import { claimTimeout, happenedJob, keepWaitingJob, resumeWaitingRuns } from "./waits";

const RUN = "11111111-1111-4111-8111-111111111111";
const WAIT = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";

const waiting: StepJob = {
  runId: RUN,
  workflowId: "44444444-4444-4444-8444-444444444444",
  userId: USER,
  version: 1,
  nodeId: "wf",
  seq: 3,
  trigger: "twitch.raid",
  stepsTaken: 2,
  tries: 0,
  chainDepth: 0,
  test: false,
  event: { ...twitchRaid.sample, id: "the-raid" },
  outputs: {},
};

function harness(match: unknown, opts: { failEnqueue?: number; failConsume?: number } = {}) {
  const kv = new Map<string, string>();
  const store = {
    get: async (k: string) => kv.get(k) ?? null,
    set: async (k: string, v: string, ...options: string[]) => {
      if (options.includes("NX") && kv.has(k)) return null;
      kv.set(k, v);
      return "OK";
    },
  };
  const enqueued: { job: StepJob; jobId: string }[] = [];
  const dropped: string[] = [];
  const askedFor: [string, string, string | null][] = [];
  let open = true;
  let enqueueFailures = opts.failEnqueue ?? 0;
  let consumeFailures = opts.failConsume ?? 0;
  const deps = {
    openFor: async (...asked: [string, string, string | null]) => {
      askedFor.push(asked);
      return open ? [{ id: WAIT, match: match as never }] : [];
    },
    consume: async () => {
      if (consumeFailures-- > 0) throw new Error("db blip");
      const was = open;
      open = false;
      return was;
    },
    store,
    enqueue: async (job: StepJob, jobId: string) => {
      if (enqueueFailures-- > 0) throw new Error("redis blip");
      enqueued.push({ job, jobId });
    },
    dropTimeout: async (jobId: string) => void dropped.push(jobId),
  };
  return { deps, store, enqueued, dropped, askedFor };
}

const followJob = { event: twitchFollow.sample, userId: USER, chainDepth: 0, test: false };

describe("resuming waiting runs", () => {
  test("a matching event claims the wait, queues It happened and drops the timeout", async () => {
    const h = harness({ personId: "67890" });
    await keepWaitingJob(h.store, WAIT, waiting, 300);
    expect(await resumeWaitingRuns(h.deps, followJob)).toBe(1);
    expect(h.enqueued[0]?.job).toMatchObject({ nodeId: "wf", seq: 4, resume: { waitId: WAIT, outcome: "happened", values: { name: "SampleViewer" } } });
    expect(h.enqueued[0]?.jobId).toEndWith("_event");
    expect(h.dropped).toHaveLength(1);
    // The next one, or the timeout job if it wasn't dropped, finds it taken.
    expect(await resumeWaitingRuns(h.deps, followJob)).toBe(0);
    expect(await claimTimeout(h.deps, WAIT)).toBe(false);
    expect(h.enqueued).toHaveLength(1);
  });

  test("the event that started the run doesn't end its wait when it's handled again", async () => {
    const h = harness({ personId: "67890" });
    await keepWaitingJob(h.store, WAIT, { ...waiting, event: twitchFollow.sample }, 300);
    expect(await resumeWaitingRuns(h.deps, followJob)).toBe(0);
    expect(await resumeWaitingRuns(h.deps, { ...followJob, event: { ...followJob.event, id: "the-next-follow" } })).toBe(1);
  });

  test("an event that ended one wait doesn't end the run's next ones when it's handled again", async () => {
    const follow = (id: string) => ({ ...followJob, event: { ...followJob.event, id } });
    /** The run waits at this job, and these follows come in one after the other. */
    const waitsAt = async (job: StepJob, ...ids: string[]) => {
      const h = harness({});
      await keepWaitingJob(h.store, WAIT, { ...job, resume: undefined }, 300);
      const moved: number[] = [];
      for (const id of ids) moved.push(await resumeWaitingRuns(h.deps, follow(id)));
      return { moved, next: h.enqueued[0]?.job ?? job };
    };
    const first = await waitsAt(waiting, "anna");
    const second = await waitsAt(first.next, "anna", "bob");
    expect([first.moved, second.moved]).toEqual([[1], [0, 1]]);
    expect((await waitsAt(second.next, "anna", "bob", "carol")).moved).toEqual([0, 0, 1]);
  });

  test("a long run keeps only the last few events that ended its waits", async () => {
    let job = waiting;
    for (let i = 0; i < 20; i++) job = happenedJob(job, WAIT, { ...followJob.event, id: `follow-${i}` }).job;
    expect(job.endedWaits).toHaveLength(10);
    expect(job.endedWaits?.at(-1)).toEndWith("follow-19");
    expect(StepJobSchema.safeParse(job).success).toBe(true);
  });

  test("asks for the waits of the person behind the event, or of nobody when they're anonymous", async () => {
    const h = harness({});
    await resumeWaitingRuns(h.deps, followJob);
    const anonymous: NeutralEventOf<"stream.cheer"> = {
      type: "stream.cheer",
      provider: "twitch",
      id: "anonymous-cheer",
      broadcasterId: "12345",
      occurredAt: "2026-12-21T20:00:00.000Z",
      data: { user: null, bits: 100, message: "" },
    };
    await resumeWaitingRuns(h.deps, { ...followJob, event: anonymous });
    expect(h.askedFor).toEqual([
      [USER, "stream.follow", "67890"],
      [USER, "stream.cheer", null],
    ]);
  });

  test("a button press ends the wait of its member, under a message of that run", async () => {
    const press = discordButtonClicked.sample as NeutralEventOf<"discord.button_clicked">;
    const { member, messageId } = press.data;
    const pressJob = { ...followJob, event: press };
    const h = harness({ personId: member.id, messageIds: [messageId], button: "Join" });
    await keepWaitingJob(h.store, WAIT, waiting, 300);
    expect(await resumeWaitingRuns(h.deps, pressJob)).toBe(1);
    expect(h.askedFor).toEqual([[USER, "discord.button_clicked", member.id]]);
    expect(h.enqueued[0]?.job).toMatchObject({ resume: { outcome: "happened", values: { id: member.id, button: "join" } } });

    const elsewhere = harness({ personId: member.id, messageIds: ["500000000000000099"], button: "join" });
    await keepWaitingJob(elsewhere.store, WAIT, waiting, 300);
    expect(await resumeWaitingRuns(elsewhere.deps, pressJob)).toBe(0);
  });

  test("a photo moves on the run that asked for it, with where it is or why there is none", async () => {
    const taken = photoEvent({ photoId: WAIT, key: "assets/u/a.jpg", at: new Date() });
    const h = harness({ photoId: WAIT });
    await keepWaitingJob(h.deps.store, WAIT, waiting, 60);
    expect(await resumeWaitingRuns(h.deps, { ...followJob, event: { ...taken, data: { ...taken.data, photoId: RUN } } })).toBe(0);
    expect(await resumeWaitingRuns(h.deps, { ...followJob, event: taken })).toBe(1);
    expect(h.enqueued[0]?.job.resume).toEqual({ waitId: WAIT, outcome: "happened", values: { key: "assets/u/a.jpg", problem: "" } });

    const none = harness({ photoId: WAIT });
    await keepWaitingJob(none.deps.store, WAIT, waiting, 60);
    await resumeWaitingRuns(none.deps, { ...followJob, event: photoEvent({ photoId: WAIT, problem: "not_live", at: new Date() }) });
    expect(none.enqueued[0]?.job.resume?.values).toEqual({ key: "", problem: "not_live" });
  });

  test("someone else, a claimed wait or a Try it sample moves nothing", async () => {
    const other = harness({ personId: "1" });
    await keepWaitingJob(other.store, WAIT, waiting, 300);
    expect(await resumeWaitingRuns(other.deps, followJob)).toBe(0);
    const sample = harness({});
    await keepWaitingJob(sample.store, WAIT, waiting, 300);
    expect(await resumeWaitingRuns(sample.deps, { ...followJob, test: true })).toBe(0);
    // Listed as open a moment before the timeout claimed it.
    const taken = harness({});
    await keepWaitingJob(taken.store, WAIT, waiting, 300);
    const listed = await taken.deps.openFor(USER, "stream.follow", "67890");
    expect(await claimTimeout(taken.deps, WAIT)).toBe(true);
    expect(await resumeWaitingRuns({ ...taken.deps, openFor: async () => listed }, followJob)).toBe(0);
    expect(taken.enqueued).toEqual([]);
  });

  test("queueing It happened fails: the event's retry queues it", async () => {
    const h = harness({}, { failEnqueue: 1 });
    await keepWaitingJob(h.store, WAIT, waiting, 300);
    await expect(resumeWaitingRuns(h.deps, followJob)).rejects.toThrow("redis blip");
    expect(await resumeWaitingRuns(h.deps, followJob)).toBe(1);
    expect(h.enqueued).toMatchObject([{ job: { seq: 4, resume: { outcome: "happened" } } }]);
  });

  test("queueing It happened fails and the time runs out: still It happened, not Time ran out", async () => {
    const h = harness({}, { failEnqueue: 1 });
    await keepWaitingJob(h.store, WAIT, waiting, 300);
    await expect(resumeWaitingRuns(h.deps, followJob)).rejects.toThrow("redis blip");
    expect(await claimTimeout(h.deps, WAIT)).toBe(false);
    expect(h.enqueued).toMatchObject([{ job: { seq: 4, resume: { outcome: "happened" } } }]);
  });

  test("closing the row fails after It happened was queued: the retry doesn't queue it again", async () => {
    const h = harness({}, { failConsume: 1 });
    await keepWaitingJob(h.store, WAIT, waiting, 300);
    await expect(resumeWaitingRuns(h.deps, followJob)).rejects.toThrow("db blip");
    await resumeWaitingRuns(h.deps, followJob);
    expect(h.enqueued).toHaveLength(1);
    expect(await resumeWaitingRuns(h.deps, followJob)).toBe(0);
  });

  test("the timeout keeps its claim on a retry; an event can't take it back", async () => {
    const h = harness({}, { failConsume: 1 });
    await keepWaitingJob(h.store, WAIT, waiting, 300);
    await expect(claimTimeout(h.deps, WAIT)).rejects.toThrow("db blip");
    expect(await resumeWaitingRuns(h.deps, followJob)).toBe(0);
    expect(await claimTimeout(h.deps, WAIT)).toBe(true);
    expect(h.enqueued).toEqual([]);
  });

  test("an event that finds no kept job leaves the wait to the timeout", async () => {
    const h = harness({});
    expect(await resumeWaitingRuns(h.deps, followJob)).toBe(0);
    expect(await claimTimeout(h.deps, WAIT)).toBe(true);
  });
});
