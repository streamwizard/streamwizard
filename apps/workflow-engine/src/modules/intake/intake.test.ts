import { describe, expect, test } from "bun:test";
import { STREAMWIZARD_BOT_USER_ID } from "@repo/twitch-api";
import { cameraLost } from "@repo/workflows/catalog/camera";
import { commandUsed } from "@repo/workflows/catalog/command";
import { discordCommandUsed, discordPollEnded } from "@repo/workflows/catalog/discord-triggers";
import { twitchAutoModHoldTrigger } from "@repo/workflows/catalog/twitch-automod";
import { twitchChatMessage, twitchFollow, twitchRaid } from "@repo/workflows/catalog/twitch";
import { readDefinition } from "@repo/workflows/definition/migrate";
import { POLL_LOOK_BACK_MS } from "@repo/workflows/events/discord";
import type { WorkflowRunMessage } from "@repo/workflows/messages";
import { type EventJob, type StepJob, stepJobId } from "@repo/workflows/queues";
import type { NeutralEventOf } from "@repo/workflows/events/types";
import type { Json } from "@repo/supabase";
import { createRateLimits, type RateLimits } from "@/modules/limits/rate";
import { memoryStore } from "@/modules/limits/test-kit";
import { createIntake } from "./intake";

const USER = "33333333-3333-4333-8333-333333333333";
const WF = "22222222-2222-4222-8222-222222222222";

const raidFlow = readDefinition({
  schemaVersion: 1,
  nodes: [
    { id: "t", type: "twitch.raid", config: {} },
    { id: "n", type: "flow.noop", config: {} },
  ],
  edges: [{ from: "t", to: "n", kind: "next" }],
});

type Opts = {
  allow?: boolean;
  maxPerMinute?: number;
  exists?: boolean;
  /** The run in the database is still running with nothing in its history. */
  noSteps?: boolean;
  /** Queueing fails this many times first (a short Redis failure). */
  failEnqueue?: number;
  own?: boolean;
  lastSendDepth?: number;
  chatConfig?: Json;
  cooldownOpen?: boolean;
  /** Real cooldowns and counters, in place of `cooldownOpen` and `allow`. */
  limits?: RateLimits;
  /** Writing the run row fails this many times first (a short database failure). */
  failStart?: number;
  testOwner?: string;
  testChatConfig?: Json;
  /** Two workflows on the event: WF, whose follow check fails, then this one for everyone. */
  followCheckFails?: string;
  /** The camera workflow's owner has Cloud OBS; the channel is live. */
  product?: boolean;
  live?: boolean;
  cameraConfig?: Json;
  commandCooldown?: Json;
  /** Asking whether the channel is live fails. */
  liveFails?: boolean;
  /** Set: the revision fails the engine's check with this problem. */
  invalid?: string;
  /** The revision isn't there anymore. */
  gone?: boolean;
  now?: string;
};

function harness(opts: Opts = {}) {
  const skipLines = new Set<string>();
  const runs: { id: string; triggerEvent?: Json; finished?: { status: string; error: string | null } }[] = [];
  let startFailures = opts.failStart ?? 0;
  const queued: { job: StepJob; jobId: string }[] = [];
  const told: WorkflowRunMessage[] = [];
  /** What analytics counted: "twitch.raid rate_limited". */
  const counted: string[] = [];
  let enqueueFailures = opts.failEnqueue ?? 0;
  const intake = createIntake({
    isOwnMessage: async () => opts.own ?? false,
    resumeWaits: async () => 0,
    claimSkipLine: async (workflowId, reason) => {
      const key = `${workflowId}:${reason}`;
      if (skipLines.has(key)) return false;
      skipLines.add(key);
      return true;
    },
    chainDepthFor: async (_b, _chatter, depth) => (opts.lastSendDepth === undefined ? depth : Math.max(depth, opts.lastSendDepth + 1)),
    triggers: async (_u, type) =>
      opts.followCheckFails
        ? [
            { workflow_id: WF, trigger_type: "twitch.chat_message", config: { who: { roles: ["follower"] } }, version: 3 },
            { workflow_id: opts.followCheckFails, trigger_type: "twitch.chat_message", config: {}, version: 3 },
          ]
        : type === "camera.lost"
        ? [{ workflow_id: WF, trigger_type: "camera.lost", config: opts.cameraConfig ?? {}, version: 3 }]
        : type === "discord.command_used"
        ? [{ workflow_id: WF, trigger_type: type, config: { commandName: "vote", description: "Vote", cooldown: opts.commandCooldown ?? {} }, version: 3 }]
        : type === "command.used" || type === "discord.poll_ended"
        ? [{ workflow_id: WF, trigger_type: type, config: {}, version: 3 }]
        : type === "stream.raid" || type === "stream.chat_message"
        ? [
            {
              workflow_id: WF,
              trigger_type: type === "stream.raid" ? "twitch.raid" : "twitch.chat_message",
              config: type === "stream.raid" ? {} : (opts.chatConfig ?? {}),
              version: 3,
            },
          ]
        : [],
    testTrigger: async (userId, workflowId) =>
      userId === (opts.testOwner ?? USER) && workflowId === WF
        ? opts.testChatConfig
          ? { workflow_id: WF, trigger_type: "twitch.chat_message", config: opts.testChatConfig, version: 5 }
          : { workflow_id: WF, trigger_type: "twitch.raid", config: {}, version: 5 }
        : null,
    audienceLookups: () => ({
      followedAt: async () => {
        if (opts.followCheckFails) throw new Error("503");
        return null;
      },
      subTier: async () => null,
      isEditor: async () => false,
    }),
    passCooldown: opts.limits?.passCooldown ?? (async () => opts.cooldownOpen ?? true),
    definition: async () => (opts.gone ? null : opts.invalid ? { ok: false, problem: opts.invalid } : { ok: true, definition: raidFlow }),
    hasProduct: async () => opts.product ?? true,
    isLive: async () => {
      if (opts.liveFails) throw new Error("db blip");
      return opts.live ?? true;
    },
    maxRunsPerMinute: async () => opts.maxPerMinute ?? (opts.limits ? 1 : 30),
    allowRun: opts.limits?.allowRun ?? (async () => opts.allow ?? true),
    startRun: async (run) => {
      if (startFailures-- > 0) throw new Error("db blip");
      const exists = opts.exists || runs.some((r) => r.id === run.id);
      runs.push(run);
      return !exists;
    },
    hasNoSteps: async () => opts.noSteps ?? false,
    enqueue: async (job, o) => {
      if (enqueueFailures-- > 0) throw new Error("redis blip");
      queued.push({ job, jobId: o.jobId });
    },
    runId: (wf, evt) => `${wf}|${evt}`,
    notify: (_userId, message) => void told.push(message),
    counts: {
      ran: (run, outcome) => void counted.push(`${run.trigger} ${outcome}`),
      skipped: (run, reason) => void counted.push(`${run.trigger} ${reason}`),
    },
    // The samples' own time.
    now: () => Date.parse(opts.now ?? twitchRaid.sample.occurredAt),
  });
  return { intake, runs, queued, told, counted };
}

const raidJob: EventJob = { event: twitchRaid.sample, userId: USER, chainDepth: 0, test: false };

describe("intake", () => {
  test("a matching event writes the run and queues its first step on the pinned version", async () => {
    const h = harness();
    const out = await h.intake.handle(raidJob);
    expect(out.started).toEqual([`${WF}|evt_twitch_sample`]);
    expect(h.queued[0]).toMatchObject({ jobId: stepJobId(`${WF}|evt_twitch_sample`, 1), job: { nodeId: "n", seq: 1, version: 3, trigger: "twitch.raid" } });
    // The steps count the run when it ends.
    expect(h.counted).toEqual([]);
  });

  test("a duplicate event starts nothing once the run has moved on", async () => {
    const h = harness({ exists: true, noSteps: false });
    expect((await h.intake.handle(raidJob)).skipped).toEqual([{ workflowId: WF, reason: "duplicate" }]);
    expect(h.queued).toEqual([]);
  });

  test("a retry after queueing the first step failed queues it, under the same job id", async () => {
    const h = harness({ failEnqueue: 1, noSteps: true });
    await expect(h.intake.handle(raidJob)).rejects.toThrow("redis blip");
    expect((await h.intake.handle(raidJob)).started).toEqual([`${WF}|evt_twitch_sample`]);
    expect(h.queued).toMatchObject([{ jobId: stepJobId(`${WF}|evt_twitch_sample`, 1), job: { nodeId: "n", seq: 1 } }]);
  });

  test("a retry starts the run that was written, also when it wouldn't be allowed anymore", async () => {
    const lost: EventJob = { event: cameraLost.sample, userId: USER, chainDepth: 0, test: false, workflowId: WF };
    const chat: EventJob = { ...raidJob, event: twitchChatMessage.sample };
    const changes: [EventJob, Opts][] = [
      [lost, { live: false }],
      [lost, { liveFails: true }],
      [chat, { cooldownOpen: false }],
    ];
    for (const [job, change] of changes) {
      const opts: Opts = { failEnqueue: 1 };
      const h = harness(opts);
      await expect(h.intake.handle(job)).rejects.toThrow("redis blip");
      Object.assign(opts, { noSteps: true }, change);
      expect((await h.intake.handle(job, true, true)).started).toHaveLength(1);
      expect(h.queued).toMatchObject([{ job: { nodeId: "n", seq: 1 } }]);
      expect(h.runs.filter((run) => run.finished)).toEqual([]);
    }
    // Without a run that waits for its first step, a retry is refused like any other try.
    const refused = harness({ live: false });
    expect((await refused.intake.handle(lost, false, true)).skipped).toEqual([{ workflowId: WF, reason: "not_allowed" }]);
    expect(refused.runs).toEqual([]);
  });

  test("over the per-minute cap the run is recorded as skipped", async () => {
    const h = harness({ allow: false });
    await h.intake.handle(raidJob);
    expect(h.runs[0]?.finished).toEqual({ status: "skipped", error: "Skipped: more than 30 runs started in one minute." });
    // More of the same that minute: skipped too, but no more history lines.
    expect((await h.intake.handle({ ...raidJob, event: { ...raidJob.event, id: "another-raid" } })).skipped).toEqual([{ workflowId: WF, reason: "rate_limited" }]);
    expect(h.runs).toHaveLength(1);
    expect(h.queued).toEqual([]);
    // Analytics counts every one of them.
    expect(h.counted).toEqual(["twitch.raid rate_limited", "twitch.raid rate_limited"]);
  });

  test("a minute full of chat commands leaves a raid its run, and the other way around", async () => {
    const limits = createRateLimits(memoryStore(), () => 0);
    let events = 0;
    const starts = async (event: EventJob["event"], times: number) => {
      const h = harness({ limits, maxPerMinute: 30 });
      let started = 0;
      for (let i = 0; i < times; i++) started += (await h.intake.handle({ ...raidJob, event: { ...event, id: `event-${++events}` } })).started.length;
      return { started, skipped: h.runs.flatMap((run) => run.finished?.error ?? []) };
    };
    expect(await starts(twitchChatMessage.sample, 31)).toEqual({ started: 30, skipped: ["Skipped: chat started more than 30 runs in one minute."] });
    expect(await starts(twitchRaid.sample, 1)).toEqual({ started: 1, skipped: [] });

    expect((await starts(twitchRaid.sample, 40)).started).toBe(29);
    expect((await starts(twitchChatMessage.sample, 1)).started).toBe(0);
  });

  test("a minute full of slash commands leaves chat and a raid their runs", async () => {
    const limits = createRateLimits(memoryStore(), () => 0);
    const h = harness({ limits, maxPerMinute: 2 });
    const start = async (event: EventJob["event"], id: string) => (await h.intake.handle({ ...raidJob, event: { ...event, id } })).started.length;
    expect([await start(discordCommandUsed.sample, "c1"), await start(discordCommandUsed.sample, "c2"), await start(discordCommandUsed.sample, "c3")]).toEqual([1, 1, 0]);
    expect(h.runs.at(-1)?.finished).toEqual({ status: "skipped", error: "Skipped: your Discord server started more than 2 runs in one minute." });
    expect(await start(twitchChatMessage.sample, "chat")).toBe(1);
    expect(await start(twitchRaid.sample, "raid")).toBe(1);
  });

  test("a slash command's cooldown is per member", async () => {
    const h = harness({ limits: createRateLimits(memoryStore()), maxPerMinute: 30, commandCooldown: { globalSeconds: 0, userSeconds: 60 } });
    const sample = discordCommandUsed.sample as NeutralEventOf<"discord.command_used">;
    const use = async (id: string, memberId: string) =>
      (await h.intake.handle({ ...raidJob, event: { ...sample, id, data: { ...sample.data, member: { id: memberId, name: "Member" } } } })).started.length;
    expect([await use("c1", "200000000000000003"), await use("c2", "200000000000000003"), await use("c3", "200000000000000004")]).toEqual([1, 0, 1]);
  });

  test("a member with very many roles: the run's row goes without them, its steps still have them", async () => {
    const h = harness();
    const sample = discordCommandUsed.sample as NeutralEventOf<"discord.command_used">;
    const roles = Array.from({ length: 250 }, (_, i) => ({ id: `14000000000000${String(i).padStart(5, "0")}`, name: `Роль участника ${i}` }));
    const event = { ...sample, data: { ...sample.data, member: { ...sample.data.member, roles } } };
    expect((await h.intake.handle({ ...raidJob, event })).started).toHaveLength(1);
    expect(h.runs[0]?.triggerEvent).toMatchObject({ data: { member: { id: sample.data.member.id } } });
    expect(h.runs[0]?.triggerEvent).not.toHaveProperty("data.member.roles");
    expect(h.queued[0]?.job.event).toEqual(event);
  });

  test("a command's long cooldown holds after the bot forgot it, for that command and that person", async () => {
    const h = harness({ limits: createRateLimits(memoryStore()), maxPerMinute: 30 });
    const sample = commandUsed.sample as NeutralEventOf<"command.used">;
    const use = async (id: string, userId: string, commandId = "a") => {
      const cooldown = { commandId, globalSeconds: 0, userSeconds: 43_200 };
      const data = { ...sample.data, workflowId: WF, user: { ...sample.data.user!, id: userId }, messageId: id, cooldown };
      return (await h.intake.handle({ ...raidJob, event: { ...sample, id, data } })).started.length;
    };
    expect([await use("c1", "7"), await use("c2", "7"), await use("c3", "8"), await use("c4", "7", "b")]).toEqual([1, 0, 1, 1]);
  });

  test("loop guard: our own chat messages are ignored", async () => {
    const own = harness({ own: true });
    expect((await own.intake.handle({ ...raidJob, event: twitchChatMessage.sample })).ignored).toBe("own_message");
  });

  test("loop guard: the bot's own message is ignored before its id is known", async () => {
    const sample = twitchChatMessage.sample as NeutralEventOf<"stream.chat_message">;
    const fromBot = { ...sample, data: { ...sample.data, user: { ...sample.data.user, id: STREAMWIZARD_BOT_USER_ID } } };
    const h = harness({ own: false });
    expect((await h.intake.handle({ ...raidJob, event: fromBot })).ignored).toBe("own_message");
    expect(h.runs).toEqual([]);
    // Held by AutoMod before it reached chat: the answer to that would be held too, and so on.
    const held = twitchAutoModHoldTrigger.sample as NeutralEventOf<"stream.automod_hold">;
    const heldFromBot = { ...held, data: { ...held.data, user: fromBot.data.user } };
    expect((await h.intake.handle({ ...raidJob, event: heldFromBot })).ignored).toBe("own_message");
    // The streamer types too, so theirs still counts.
    const fromStreamer = { ...sample, data: { ...sample.data, user: { ...sample.data.user, id: sample.broadcasterId } } };
    expect((await h.intake.handle({ ...raidJob, event: fromStreamer })).started).toHaveLength(1);
  });

  test("loop guard: chat right after our own send counts deeper; past the limit the run is skipped with one line", async () => {
    const chatJob = { ...raidJob, event: twitchChatMessage.sample };
    const ok = harness({ lastSendDepth: 2 });
    await ok.intake.handle(chatJob);
    expect(ok.queued[0]?.job.chainDepth).toBe(3);

    const deep = harness({ lastSendDepth: 3 });
    expect((await deep.intake.handle(chatJob)).skipped).toEqual([{ workflowId: WF, reason: "chain_too_deep" }]);
    expect(deep.runs[0]?.finished).toEqual({ status: "skipped", error: "Skipped: this looked like a loop between chat bots." });
    expect(deep.queued).toEqual([]);
  });

  test("loop guard: a command on Twitch counts as the chat message it was typed in, one in Discord doesn't", async () => {
    const used = commandUsed.sample as NeutralEventOf<"command.used">;
    const job = (patch: Partial<typeof used.data> = {}) => ({ ...raidJob, event: { ...used, data: { ...used.data, workflowId: WF, ...patch } } });
    expect((await harness({ own: true }).intake.handle(job())).ignored).toBe("own_message");
    expect((await harness({ lastSendDepth: 3 }).intake.handle(job())).skipped).toEqual([{ workflowId: WF, reason: "chain_too_deep" }]);
    const inDiscord = job({ platform: "discord", messageId: null, user: null });
    expect((await harness({ own: true, lastSendDepth: 3 }).intake.handle(inDiscord)).started).toHaveLength(1);
    expect((await harness().intake.handle(job({ workflowId: "another" }))).started).toEqual([]);
  });

  test("a revision the engine's check refuses never runs; the history says why", async () => {
    const h = harness({ invalid: "This workflow needs fixing before it can run." });
    expect((await h.intake.handle(raidJob)).skipped).toEqual([{ workflowId: WF, reason: "definition_invalid" }]);
    expect(h.runs[0]?.finished).toEqual({ status: "failed", error: "This workflow needs fixing before it can run." });
    expect(h.queued).toEqual([]);
  });

  test("who can use this and cooldowns drop the run without a history line", async () => {
    const chatJob = { ...raidJob, event: twitchChatMessage.sample };
    const mods = harness({ chatConfig: { who: { roles: ["moderator"] } } });
    expect((await mods.intake.handle(chatJob)).skipped).toEqual([{ workflowId: WF, reason: "not_allowed" }]);
    expect(mods.runs).toEqual([]);
    expect(mods.counted).toEqual([]);

    const cooling = harness({ cooldownOpen: false });
    expect((await cooling.intake.handle(chatJob)).started).toEqual([]);
    expect(cooling.runs).toEqual([]);
  });

  test("a start that failed doesn't use up the cooldown or the per-minute cap for its own retry", async () => {
    const h = harness({ failStart: 1, limits: createRateLimits(memoryStore()), chatConfig: { cooldown: { globalSeconds: 60, userSeconds: 60 } } });
    const chatJob = { ...raidJob, event: twitchChatMessage.sample };
    await expect(h.intake.handle(chatJob)).rejects.toThrow("db blip");
    expect((await h.intake.handle(chatJob)).started).toHaveLength(1);
    expect(h.queued).toHaveLength(1);
    // The next message is on cooldown.
    const next = { ...chatJob, event: { ...chatJob.event, id: "another-message" } };
    expect((await h.intake.handle(next)).skipped).toEqual([{ workflowId: WF, reason: "not_allowed" }]);
  });

  test("a follow check that fails is tried again, and doesn't hold up the other workflow", async () => {
    const other = "55555555-5555-4555-8555-555555555555";
    const chatJob = { ...raidJob, event: twitchChatMessage.sample };
    const h = harness({ followCheckFails: other });
    await expect(h.intake.handle(chatJob, false)).rejects.toThrow("503");
    expect(h.queued.map((q) => q.job.workflowId)).toEqual([other]);
    expect(h.runs).toHaveLength(1);

    // The last attempt: one history line instead of silence.
    const last = harness({ followCheckFails: other, exists: true });
    await expect(last.intake.handle(chatJob, true)).rejects.toThrow("503");
    expect(last.runs[0]).toMatchObject({ workflowId: WF, finished: { status: "skipped", error: "Skipped: we couldn't check whether this person may use it." } });
  });

  test("a test run starts only the named workflow, on or off, and only for its owner", async () => {
    const h = harness();
    const out = await h.intake.handle({ ...raidJob, test: true, workflowId: WF });
    expect(out.started.length).toBe(1);
    expect(h.queued[0]?.job).toMatchObject({ test: true, version: 5 });

    const other = harness({ testOwner: "44444444-4444-4444-8444-444444444444" });
    expect((await other.intake.handle({ ...raidJob, test: true, workflowId: WF })).started).toEqual([]);
    expect((await other.intake.handle({ ...raidJob, test: true })).started).toEqual([]);
  });

  test("a test run ignores the trigger's own filters, so Try it always runs", async () => {
    const h = harness({ testChatConfig: { command: "!other" } });
    const out = await h.intake.handle({ event: twitchChatMessage.sample, userId: USER, chainDepth: 0, test: true, workflowId: WF });
    expect(out.started.length).toBe(1);
  });

  test("a test that doesn't start tells the builder why, every time", async () => {
    const test = { ...raidJob, test: true, workflowId: WF };
    for (const [opts, error] of [
      [{ allow: false }, "Skipped: more than 30 runs started in one minute."],
      [{ invalid: "This workflow needs fixing before it can run." }, "This workflow needs fixing before it can run."],
      [{ gone: true }, "This version of the workflow is gone. Reload the page and try again."],
    ] as const) {
      const h = harness(opts);
      await h.intake.handle(test);
      await h.intake.handle(test);
      expect(h.told).toMatchObject([1, 2].map(() => ({ kind: "finished", workflowId: WF, test: true, status: "failed", error })));
    }
    const real = harness({ allow: false });
    await real.intake.handle(raidJob);
    expect(real.told).toEqual([]);
  });

  test("an event from before the engine was down starts nothing, with one line in the history", async () => {
    const h = harness({ now: "2026-12-17T20:10:01.000Z" });
    expect(await h.intake.handle(raidJob)).toMatchObject({ started: [], skipped: [{ workflowId: WF, reason: "too_late" }] });
    expect(h.runs[0]?.finished).toMatchObject({ status: "skipped", error: "Skipped: this happened more than 10 minutes before we could handle it." });
    expect((await harness({ now: "2026-12-17T20:09:59.000Z" }).intake.handle(raidJob)).started).toHaveLength(1);
  });

  test("a poll that ended while the bot was away still starts something, for as long as the bot looks back", async () => {
    const poll: EventJob = { ...raidJob, event: discordPollEnded.sample };
    const after = (ms: number) => harness({ now: new Date(Date.parse(discordPollEnded.sample.occurredAt) + ms).toISOString() });
    expect((await after(POLL_LOOK_BACK_MS).intake.handle(poll)).started).toHaveLength(1);
    const late = after(POLL_LOOK_BACK_MS + 11 * 60_000);
    expect(await late.intake.handle(poll)).toMatchObject({ started: [], skipped: [{ workflowId: WF, reason: "too_late" }] });
    expect(late.runs[0]?.finished?.error).toBe("Skipped: this happened more than 12 hours before we could handle it.");
  });

  test("no matching workflow, nothing happens", async () => {
    const h = harness();
    const follow: EventJob = { ...raidJob, event: twitchFollow.sample };
    expect(await h.intake.handle(follow)).toEqual({ started: [], skipped: [] });
  });
});

describe("camera triggers", () => {
  const lost: EventJob = { event: cameraLost.sample, userId: USER, chainDepth: 0, test: false, workflowId: WF };

  test("start only with the product, and by default only while live", async () => {
    expect((await harness().intake.handle(lost)).started).toHaveLength(1);
    expect((await harness({ product: false }).intake.handle(lost)).skipped).toEqual([{ workflowId: WF, reason: "not_allowed" }]);
    expect((await harness({ live: false }).intake.handle(lost)).skipped).toEqual([{ workflowId: WF, reason: "not_allowed" }]);
    expect((await harness({ live: false, cameraConfig: { onlyLive: false } }).intake.handle(lost)).started).toHaveLength(1);
  });

  test("a failed live check is tried again, and the history says so at the end", async () => {
    const h = harness({ liveFails: true });
    await expect(h.intake.handle(lost)).rejects.toThrow("db blip");
    expect(h.runs).toEqual([]);
    expect(h.counted).toEqual([]);
    await expect(h.intake.handle(lost, true)).rejects.toThrow("db blip");
    expect(h.runs[0]?.finished).toEqual({ status: "skipped", error: "Skipped: we couldn't check whether this may run now." });
    expect(h.counted).toEqual(["camera.lost check_failed"]);
  });
});
