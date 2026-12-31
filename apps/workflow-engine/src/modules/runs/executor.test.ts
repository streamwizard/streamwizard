import { describe, expect, setSystemTime, test } from "bun:test";
import { discordMemberJoined } from "@repo/workflows/catalog/discord-triggers";
import { twitchGiftSub } from "@repo/workflows/catalog/twitch";
import { evaluateCondition } from "@repo/workflows/conditions/evaluate";
import { readDefinition } from "@repo/workflows/definition/migrate";
import { resolveTemplate, UnknownVariableError } from "@repo/workflows/variables/resolve";
import type { NeutralEventOf } from "@repo/workflows/events/types";
import type { StepJob } from "@repo/workflows/queues";
import type { StepResults } from "./step-results";
import type { BoundHandler } from "@/modules/steps/types";
import { StepError } from "@/modules/steps/types";
import { claimTimeout } from "@/modules/waits/waits";
import { randomChatterHandler } from "@/modules/steps/twitch/lookups";
import { servicesWith } from "@/modules/steps/twitch/test-kit";
import { fakeState } from "@/modules/steps/state/fake-state";
import { definition, harness, IDS, job, keptResults } from "./test-kit";

describe("executor", () => {
  test("a step of a product the plan doesn't have is skipped and the run goes on", async () => {
    const without = harness({ actType: "obs.switch_scene", actConfig: { scene: "BRB" } });
    expect(await without.executor.run(job("act", 2), false)).toEqual({ kind: "next", nodeId: "wait", delayMs: 0 });
    expect(without.logs[0]).toMatchObject({ outcome: "skipped", message: "This step comes with Cloud OBS, which isn't in your plan right now." });
    const withIt = harness({ actType: "obs.switch_scene", actConfig: { scene: "BRB" }, products: ["cloud_obs"] });
    await withIt.executor.run(job("act", 2), false);
    expect(withIt.logs[0]?.outcome).toBe("ok");
  });

  test("a step whose Twitch scope is missing is skipped and the run goes on", async () => {
    const h = harness({ actType: "twitch.shoutout", scopes: ["user:write:chat"] });
    expect(await h.executor.run(job("act", 2), false)).toEqual({ kind: "next", nodeId: "wait", delayMs: 0 });
    expect(h.logs[0]).toMatchObject({ outcome: "skipped", message: "Reconnect Twitch to use this step." });
    const reconnected = harness({ actType: "twitch.shoutout", scopes: [], freshScopes: ["moderator:manage:shoutouts"] });
    await reconnected.executor.run(job("act", 2), false);
    expect(reconnected.logs[0]?.outcome).toBe("ok");
    const ok = harness({ actType: "twitch.shoutout", scopes: ["moderator:manage:shoutouts"] });
    await ok.executor.run(job("act", 2), false);
    expect(ok.logs[0]?.outcome).toBe("ok");
  });

  test("a step a test leaves out is skipped in a test run only", async () => {
    let ran = 0;
    const result = async () => (ran++, { ok: true as const });
    const h = harness({ actType: "twitch.shoutout", result });
    expect(await h.executor.run({ ...job("act", 2), test: true }, false)).toMatchObject({ kind: "next", nodeId: "wait" });
    expect(h.logs[0]).toMatchObject({ outcome: "skipped", message: "Shoutouts are skipped in a test run." });
    expect(ran).toBe(0);
    await harness({ actType: "twitch.shoutout", result }).executor.run(job("act", 2), false);
    expect(ran).toBe(1);
  });

  test("a step with its own ways out goes the way its handler says, and the first one in a test", async () => {
    const adds = readDefinition({
      schemaVersion: 1,
      nodes: [
        { id: "t", type: "command.used", config: {} },
        { id: "act", type: "command.add", config: { name: "!a", answer: "hi" } },
        ...["done", "taken", "refused"].map((id) => ({ id, type: "flow.end", config: {} })),
      ],
      edges: [{ from: "t", to: "act", kind: "next" }, ...["done", "taken", "refused"].map((id) => ({ from: "act", to: id, kind: `path:${id}` }))],
    });
    const h = harness({ definition: adds, actType: "command.add", result: async () => ({ ok: true, outputs: { name: "!a" }, way: "path:taken" }) });
    expect(await h.executor.run(job("act", 2), false)).toMatchObject({ kind: "next", nodeId: "taken" });
    expect(await h.executor.run({ ...job("act", 2), test: true }, false)).toMatchObject({ kind: "next", nodeId: "done" });
  });

  test("time checks and texts go by the workflow's own timezone", async () => {
    // Thursday evening in UTC, Friday morning in Tokyo.
    setSystemTime(new Date("2026-12-17T20:00:00Z"));
    try {
      let text = "";
      const onFriday = { when: { field: "global.weekday", op: "eq", value: "Friday" } };
      const tokyo = readDefinition({ ...definition, timeZone: "Asia/Tokyo", nodes: definition.nodes.map((n) => (n.id === "c" ? { ...n, config: onFriday } : n.id === "act" ? { ...n, type: "flow.noop" } : n)) });
      const h = harness({ definition: tokyo, result: async ({ scope }) => ((text = resolveTemplate("{{ global.weekday }} {{ global.time }}", scope)), { ok: true }) });
      expect(await h.executor.run(job("c"), false)).toMatchObject({ kind: "next", nodeId: "act" });
      await h.executor.run(job("act", 2), false);
      expect(text).toBe("Friday 05:00");
    } finally {
      setSystemTime();
    }
  });

  test("a random chatter leaves out who started the run, a gifter included", async () => {
    const event = twitchGiftSub.sample as NeutralEventOf<"stream.gift_sub">;
    const gifter = event.data.gifter;
    if (!gifter) throw new Error("the sample has a gifter");
    const services = servicesWith({ chat: { getChatters: async () => ({ chatters: [{ user_id: gifter.id, user_login: gifter.login, user_name: gifter.name }], total: 1 }) } });
    const pick = (input: Parameters<BoundHandler["run"]>[0]) => randomChatterHandler.run({ ...input, config: { skipStarter: true }, services });
    const h = harness({ result: pick });
    await h.executor.run({ ...job("act", 2), event }, false);
    expect(h.logs[0]).toMatchObject({ outcome: "skipped", message: "There was nobody else in chat to pick." });

    // An anonymous gift: nobody to leave out.
    const anonymous = harness({ result: pick });
    await anonymous.executor.run({ ...job("act", 2), event: { ...event, data: { ...event.data, gifter: null } } }, false);
    expect(anonymous.logs[0]?.outcome).toBe("ok");
  });

  test("progress is pushed for every logged step and the end of the run", async () => {
    const h = harness();
    await h.executor.run(job("end", 3), false);
    expect(h.notified).toEqual(["step", "finished"]);
  });

  test("a condition follows yes or no", async () => {
    const yes = harness();
    expect(await yes.executor.run(job("c", 1, 42), false)).toEqual({ kind: "next", nodeId: "act", delayMs: 0 });
    expect(yes.logs[0]?.message).toBe("Condition met: Yes");
    expect(yes.queued[0]?.jobId).toBe(`step_${IDS.run}_2`);
    const no = harness();
    expect(await no.executor.run(job("c", 1, 3), false)).toEqual({ kind: "next", nodeId: "end", delayMs: 0 });
  });

  test("a condition on a Discord member follows their roles, and is a No when the bot didn't know them", async () => {
    const VIP = "400000000000000001";
    const checks = readDefinition({
      schemaVersion: 1,
      nodes: [
        { id: "t", type: "discord.member_joined", config: {} },
        { id: "c", type: "flow.condition", config: { when: { field: "event.member.roles", op: "contains", value: VIP } } },
        { id: "yes", type: "flow.end", config: {} },
        { id: "no", type: "flow.end", config: {} },
      ],
      edges: [
        { from: "t", to: "c", kind: "next" },
        { from: "c", to: "yes", kind: "yes" },
        { from: "c", to: "no", kind: "no" },
      ],
    });
    const { sample } = discordMemberJoined;
    const goesTo = async (roles: { id: string; name: string }[] | undefined) => {
      const event = { ...sample, data: { ...sample.data, member: { id: "1", name: "Mia", roles } } } as StepJob["event"];
      return harness({ definition: checks }).executor.run({ ...job("c"), trigger: "discord.member_joined", event }, false);
    };
    expect(await goesTo([{ id: VIP, name: "VIP" }])).toMatchObject({ nodeId: "yes" });
    expect(await goesTo([])).toMatchObject({ nodeId: "no" });
    expect(await goesTo(undefined)).toMatchObject({ nodeId: "no" });
  });

  test("Choose a path takes the first matching path, else Otherwise, and logs which", async () => {
    const atLeast = (n: number) => ({ all: [{ field: "event.viewers", op: "gte" as const, value: n }] });
    const chooser = readDefinition({
      schemaVersion: 1,
      nodes: [
        { id: "t", type: "twitch.raid", config: {} },
        {
          id: "cp",
          type: "flow.choose_path",
          config: {
            paths: [
              { id: "big", name: "50+", when: atLeast(50) },
              { id: "mid", name: "10+", when: atLeast(10) },
            ],
          },
        },
        { id: "a", type: "flow.end", config: {} },
        { id: "b", type: "flow.end", config: {} },
        { id: "c", type: "flow.end", config: {} },
      ],
      edges: [
        { from: "t", to: "cp", kind: "next" },
        { from: "cp", to: "a", kind: "path:big" },
        { from: "cp", to: "b", kind: "path:mid" },
        { from: "cp", to: "c", kind: "otherwise" },
      ],
    });
    const run = async (viewers: number) => {
      const h = harness({ definition: chooser });
      const out = await h.executor.run(job("cp", 1, viewers), false);
      return { out, message: h.logs[0]?.message };
    };
    expect(await run(80)).toEqual({ out: { kind: "next", nodeId: "a", delayMs: 0 }, message: "Took path: 50+" });
    expect(await run(42)).toEqual({ out: { kind: "next", nodeId: "b", delayMs: 0 }, message: "Took path: 10+" });
    expect(await run(3)).toEqual({ out: { kind: "next", nodeId: "c", delayMs: 0 }, message: "Took path: Otherwise" });
  });

  test("an action logs, passes its outputs on and queues the next step", async () => {
    const h = harness();
    await h.executor.run(job("act", 2), false);
    // The log row keeps what it returned, for the step details window.
    expect(h.logs).toEqual([{ seq: 2, nodeId: "act", outcome: "ok", message: "Do nothing", detail: { outputs: { id: "x" } } }]);
    expect(h.queued[0]?.job).toMatchObject({ nodeId: "wait", seq: 3, outputs: { act: { id: "x" } } });
  });

  test("a wait delays the next step; a branch without a next step ends the run", async () => {
    const h = harness();
    await h.executor.run(job("wait", 3), false);
    expect(h.finished).toEqual([{ status: "succeeded", error: null }]);
    const end = harness();
    await end.executor.run(job("end", 2), false);
    expect(end.finished).toEqual([{ status: "succeeded", error: null }]);
  });

  test("a skip is logged and the run continues", async () => {
    const h = harness({ result: async () => ({ skip: "Overlay wasn't open" }) });
    await h.executor.run(job("act", 2), false);
    expect(h.logs[0]).toMatchObject({ outcome: "skipped", message: "Overlay wasn't open" });
    expect(h.queued[0]?.job.nodeId).toBe("wait");
  });

  test("a skipped step leaves its values empty: a fallback applies, a condition doesn't match, an unknown value still fails", async () => {
    const skipped = harness({ actType: "twitch.create_clip", result: async () => ({ skip: "Clips only work while you're live." }) });
    await skipped.executor.run(job("act", 2), false);
    const { outputs, event } = skipped.queued[0]?.job ?? job("act");
    expect(outputs).toEqual({ act: { clipId: null, clipUrl: null } });
    const scope = { event: event.data, steps: outputs };
    expect(resolveTemplate('Clip: {{ steps.act.clipUrl | "none" }}', scope)).toBe("Clip: none");
    expect(resolveTemplate("Clip: {{ steps.act.clipUrl }}", scope)).toBe("Clip:");
    expect(() => resolveTemplate("{{ steps.act.nope }}", scope)).toThrow(UnknownVariableError);
    expect(evaluateCondition({ field: "steps.act.clipUrl", op: "exists" }, scope)).toBe(false);
    expect(evaluateCondition({ field: "steps.act.clipUrl", op: "neq", value: "x" }, scope)).toBe(false);

    const noScope = harness({ actType: "twitch.create_clip", scopes: [] });
    await noScope.executor.run(job("act", 2), false);
    expect(noScope.logs[0]?.outcome).toBe("skipped");
    expect(noScope.queued[0]?.job.outputs).toEqual({ act: { clipId: null, clipUrl: null } });
  });

  test("a rate limit runs the same step again later", async () => {
    const h = harness({ result: async () => ({ retryAt: new Date("2026-12-17T20:02:00Z"), reason: "cooldown" }) });
    expect(await h.executor.run(job("act", 2), false)).toEqual({ kind: "next", nodeId: "act", delayMs: 120_000 });
    expect(h.logs[0]?.outcome).toBe("rescheduled");
    expect(h.queued[0]).toMatchObject({ jobId: `step_${IDS.run}_3`, job: { nodeId: "act", seq: 3 } });
  });

  test("a step that is put off knows how often; the next step starts at 0", async () => {
    const seen: number[] = [];
    const h = harness({
      result: async ({ ctx }) => {
        seen.push(ctx.tries);
        return ctx.tries < 2 ? { retryAt: new Date("2026-12-17T20:02:00Z"), reason: "cooldown" } : { ok: true };
      },
    });
    await h.executor.run(job("act", 2), false);
    for (let i = 0; i < 2; i++) await h.executor.run(h.queued.at(-1)!.job, false);
    expect(seen).toEqual([0, 1, 2]);
    expect(h.queued.at(-1)?.job).toMatchObject({ nodeId: "wait", seq: 5, tries: 0 });
  });

  test("a retryable failure is rethrown until the last attempt, then fails the run and is reported", async () => {
    const boom = new Error("network");
    const h = harness({ result: async () => { throw boom; } });
    await expect(h.executor.run(job("act", 2), false)).rejects.toBe(boom);
    expect(h.finished).toEqual([]);
    const last = await h.executor.run(job("act", 2), true);
    expect(last).toMatchObject({ kind: "finished", status: "failed", unexpected: boom });
    expect(h.logs.at(-1)?.outcome).toBe("failed");
  });

  test("a non-retryable StepError fails at once with its own message and isn't reported", async () => {
    const h = harness({ result: async () => { throw new StepError("Reconnect Twitch to use this step.", false); } });
    const out = await h.executor.run(job("act", 2), false);
    expect(out).toEqual({ kind: "finished", status: "failed", error: "Reconnect Twitch to use this step.", unexpected: undefined });
  });

  test("a switched-off workflow, a missing node and too many steps end the run", async () => {
    const off = harness({ enabled: false });
    await off.executor.run(job("act", 2), false);
    expect(off.finished[0]?.status).toBe("cancelled");
    const gone = harness();
    await gone.executor.run(job("nope", 2), false);
    expect(gone.finished[0]?.status).toBe("failed");
    const long = harness({ maxSteps: 2 });
    await long.executor.run(job("act", 3), false);
    expect(long.finished[0]).toEqual({ status: "failed", error: "This run took more steps than your plan allows." });
  });

  test("End and running a step again don't use up the step budget", async () => {
    // At its limit, the run still reaches its End.
    const atEnd = harness({ maxSteps: 2 });
    await atEnd.executor.run(job("end", 3, 42, 2), false);
    expect(atEnd.finished[0]).toEqual({ status: "succeeded", error: null });
    // A step Twitch put off three times is still its first step.
    const retried = harness({ maxSteps: 2 });
    await retried.executor.run(job("act", 4, 42, 1), false);
    expect(retried.finished).toEqual([]);
    expect(retried.queued[0]?.job).toMatchObject({ seq: 5, stepsTaken: 2 });
    // Past the hard cap on jobs, the run stops.
    const stuck = harness();
    await stuck.executor.run(job("act", 200, 42, 1), false);
    expect(stuck.finished[0]).toEqual({ status: "failed", error: "This run took too many steps and was stopped." });
  });

  test("a retry after the step's log failed reuses the result instead of running the step again", async () => {
    const stored = new Map<string, unknown>();
    const stepResults: StepResults = {
      get: async (runId, seq) => (stored.get(`${runId}:${seq}`) as never) ?? null,
      save: async (runId, seq, result) => void stored.set(`${runId}:${seq}`, result),
    };
    let calls = 0;
    const h = harness({ stepResults, failFirstLog: true, result: async () => (calls++, { ok: true, outputs: { id: "x" } }) });
    await expect(h.executor.run(job("act", 2), false)).rejects.toThrow("db blip");
    await h.executor.run(job("act", 2), false);
    expect(calls).toBe(1);
    expect(h.logs).toEqual([{ seq: 2, nodeId: "act", outcome: "ok", message: "Do nothing", detail: { outputs: { id: "x" } } }]);
  });

  test("a retry after the step's log failed still goes the way the step picked", async () => {
    const adds = readDefinition({
      schemaVersion: 1,
      nodes: [
        { id: "t", type: "command.used", config: {} },
        { id: "act", type: "command.add", config: { name: "!a", answer: "hi" } },
        { id: "answer", type: "flow.wait", config: { seconds: 5 } },
        ...["taken", "refused"].map((id) => ({ id, type: "flow.end", config: {} })),
      ],
      edges: [
        { from: "t", to: "act", kind: "next" },
        { from: "act", to: "answer", kind: "path:done" },
        ...["taken", "refused"].map((id) => ({ from: "act", to: id, kind: `path:${id}` })),
      ],
    });
    let calls = 0;
    const h = harness({
      definition: adds,
      actType: "command.add",
      stepResults: keptResults(),
      failFirstLog: true,
      result: async () => (calls++, { ok: true, outputs: { name: "!a" }, way: "path:done" }),
    });
    await expect(h.executor.run(job("act", 2), false)).rejects.toThrow("db blip");
    expect(await h.executor.run(job("act", 2), false, 2)).toEqual({ kind: "next", nodeId: "answer", delayMs: 0 });
    expect(calls).toBe(1);
    expect(h.finished).toEqual([]);
  });

  test("a line too long for the history is cut, not refused, and the run goes on", async () => {
    const long = `Blocked "${"x".repeat(495)}"`;
    const h = harness({ result: async () => ({ ok: true, message: long }) });
    await h.executor.run(job("act", 2), false);
    expect(h.logs[0]?.message).toBe(long.slice(0, 500));
    expect(h.queued[0]?.job.nodeId).toBe("wait");
    // The same for the reason a run failed, without half an emoji at the end.
    const failing = harness({ result: async () => { throw new StepError(`${"x".repeat(499)}\u{1F389}`, false); } });
    await failing.executor.run(job("act", 2), false);
    expect(failing.logs[0]?.message).toBe("x".repeat(499));
    expect(failing.finished).toEqual([{ status: "failed", error: "x".repeat(499) }]);
  });

  test("a line with half an emoji in it is repaired, not refused", async () => {
    const h = harness({ result: async () => ({ ok: true, message: "Said \ud83c" }) });
    await h.executor.run(job("act", 2), false);
    expect(h.logs[0]?.message).toBe("Said \ufffd");
  });

  test("a random split takes a path by weight, and the same one when the job runs again", async () => {
    const split = readDefinition({
      schemaVersion: 1,
      nodes: [
        { id: "t", type: "twitch.raid", config: {} },
        { id: "rs", type: "flow.random_split", config: { paths: [{ id: "a", name: "Always", weight: 100 }, { id: "b", name: "Never", weight: 1 }] } },
        { id: "ea", type: "flow.end", config: {} },
        { id: "eb", type: "flow.end", config: {} },
      ],
      edges: [
        { from: "t", to: "rs", kind: "next" },
        { from: "rs", to: "ea", kind: "path:a" },
        { from: "rs", to: "eb", kind: "path:b" },
      ],
    });
    const first = harness({ definition: split });
    await first.executor.run(job("rs", 1), false);
    const again = harness({ definition: split });
    await again.executor.run(job("rs", 1), false);
    expect(first.queued[0]?.job.nodeId).toBe(again.queued[0]?.job.nodeId ?? "");
    expect(first.logs[0]?.message).toMatch(/^Took path: (Always|Never) \(at random\)$/);
  });

  describe("wait for something", () => {
    const waitFor = readDefinition({
      schemaVersion: 1,
      nodes: [
        { id: "t", type: "twitch.raid", config: {} },
        { id: "wf", type: "flow.wait_for", config: { event: "stream.follow", who: "same", command: "", seconds: 300 } },
        { id: "yes", type: "flow.end", config: {} },
        { id: "no", type: "flow.end", config: {} },
      ],
      edges: [
        { from: "t", to: "wf", kind: "next" },
        { from: "wf", to: "yes", kind: "yes" },
        { from: "wf", to: "no", kind: "no" },
      ],
    });

    test("starting saves a wait for the same person and queues the timeout, then parks the run", async () => {
      const h = harness({ definition: waitFor });
      expect(await h.executor.run(job("wf", 1), false)).toEqual({ kind: "waiting" });
      expect(h.waits[0]).toMatchObject({ topic: "stream.follow", match: { personId: "67890" }, nodeId: "wf" });
      expect(h.queued[0]).toMatchObject({ delayMs: 300_000, job: { nodeId: "wf", seq: 2, resume: { outcome: "timeout" } } });
      expect(h.finished).toEqual([]);
      // The job is kept before the wait can be found: an event needs it to move the run on.
      expect(h.waitCalls).toEqual(["keepJob", "create"]);
    });

    test("a wait whose line can't be written is not saved, so a run that is given up doesn't move on later", async () => {
      const h = harness({ definition: waitFor, failFirstLog: true });
      expect(String(await h.executor.run(job("wf", 1), true).catch((e) => e))).toBe("Error: db blip");
      expect(h.waitCalls).toEqual([]);
      expect(h.queued).toEqual([]);
    });

    test("the command counts for a chat message only, not when the step was changed to another event", async () => {
      const matchFor = async (event: string) => {
        const nodes = waitFor.nodes.map((n) => (n.id === "wf" ? { ...n, config: { event, who: "anyone", command: "!yes", seconds: 300 } } : n));
        const h = harness({ definition: { ...waitFor, nodes } });
        await h.executor.run(job("wf", 1), false);
        return h.waits[0];
      };
      expect(await matchFor("stream.chat_message")).toMatchObject({ topic: "stream.chat_message", match: { command: "!yes" } });
      expect(await matchFor("stream.follow")).toHaveProperty("match", {});
    });

    describe("for a button in Discord", () => {
      const MESSAGE = "500000000000000001";
      const VIEWER = { discord_user_id: "200000000000000003", twitch_user_id: "67890", twitch_login: "sampleviewer", twitch_display_name: "SampleViewer", guildIds: ["100000000000000001"] };
      const nodes = waitFor.nodes.map((n) => (n.id === "wf" ? { ...n, config: { event: "discord.button_clicked", who: "same", button: "join", seconds: 300 } } : n));
      const post = { id: "post", type: "discord.send_message", config: { channelId: "300000000000000001", text: "Join?", buttons: [{ id: "b1", label: "Join", name: "Join" }] } };
      const definition = { ...waitFor, nodes: [...nodes, post] };
      const waiting = { ...job("wf", 1), outputs: { post: { messageId: MESSAGE } } };

      test("the raider is found in Discord by the link they made", async () => {
        const asked: unknown[] = [];
        const linkedViewer = async (...question: unknown[]) => {
          asked.push(question);
          return VIEWER;
        };
        const h = harness({ definition, linkedViewer, products: ["discord_bot"] });
        expect(await h.executor.run(waiting, false)).toEqual({ kind: "waiting" });
        expect(asked).toEqual([[IDS.user, { twitchUserId: "67890" }]]);
        expect(h.waits[0]).toMatchObject({ topic: "discord.button_clicked", match: { personId: VIEWER.discord_user_id, messageIds: [MESSAGE], button: "join" } });
      });

      test.each([
        ["somebody who didn't link", { linkedViewer: async () => null, products: ["discord_bot"] }, waiting, "haven't connected Discord and Twitch"],
        ["a message that was never sent", { linkedViewer: async () => VIEWER, products: ["discord_bot"] }, { ...waiting, outputs: {} }, "no message with that button"],
        ["an account without the Discord bot", { linkedViewer: async () => VIEWER }, waiting, "isn't on your account"],
      ])("%s: down the other way at once, with the reason", async (_who, opts, step, reason) => {
        const h = harness({ definition, ...opts });
        await h.executor.run(step, false);
        expect(h.waits).toEqual([]);
        expect(h.queued[0]).toMatchObject({ delayMs: 0, job: { nodeId: "no", outputs: { wf: { name: null, id: null, button: null } } } });
        expect(h.logs[0]).toMatchObject({ outcome: "skipped", message: expect.stringContaining(reason) });
      });

      test("a link that can't be looked up isn't a no: the step is tried again", async () => {
        const h = harness({ definition, linkedViewer: () => Promise.reject(new Error("db blip")), products: ["discord_bot"] });
        await expect(h.executor.run(waiting, false)).rejects.toThrow("db blip");
        expect(h.queued).toEqual([]);
      });
    });

    test("the event came: down It happened, with who did it for later steps", async () => {
      const h = harness({ definition: waitFor });
      const resumed = { ...job("wf", 2), resume: { waitId: IDS.run, outcome: "happened" as const, values: { name: "Raider", id: "67890", text: "" } } };
      await h.executor.run(resumed, false);
      expect(h.queued[0]?.job).toMatchObject({ nodeId: "yes", outputs: { wf: { name: "Raider" } } });
      expect(h.queued[0]?.job.resume).toBeUndefined();
    });

    test("time ran out: down the other way, unless the event already took the wait", async () => {
      const timeout = { ...job("wf", 2), resume: { waitId: IDS.run, outcome: "timeout" as const } };
      const free = harness({ definition: waitFor });
      await free.executor.run(timeout, false);
      expect(free.queued[0]?.job.nodeId).toBe("no");
      // Nobody did it: its values are there for later steps, but empty.
      expect(free.queued[0]?.job.outputs).toEqual({ wf: { name: null, id: null, text: null } });
      const taken = harness({ definition: waitFor, waitFree: false });
      expect(await taken.executor.run(timeout, false)).toEqual({ kind: "waiting" });
      expect(taken.queued).toEqual([]);
      expect(taken.logs).toEqual([]);
    });

    test("time ran out but the history line failed: the retry still goes down the other way", async () => {
      const timeout = { ...job("wf", 2), resume: { waitId: IDS.run, outcome: "timeout" as const } };
      const kv = new Map<string, string>();
      const store = {
        get: async (k: string) => kv.get(k) ?? null,
        set: async (k: string, v: string) => (kv.has(k) ? null : kv.set(k, v)),
      };
      let open = true;
      const consume = async () => {
        const was = open;
        open = false;
        return was;
      };
      const h = harness({
        definition: waitFor,
        failFirstLog: true,
        claimTimeout: (waitId) => claimTimeout({ store, consume, enqueue: async () => {} }, waitId),
      });
      await expect(h.executor.run(timeout, false)).rejects.toThrow("db blip");
      await h.executor.run(timeout, false);
      expect(h.queued.map((q) => q.job.nodeId)).toEqual(["no"]);
    });
  });

  test("a condition reads channel values and the event viewer's values", async () => {
    const withCondition = (field: string) =>
      readDefinition({
        ...definition,
        nodes: definition.nodes.map((n) => (n.id === "c" ? { ...n, config: { when: { field, op: "gte", value: 5 } } } : n)),
      });
    const { state } = fakeState({ channel: { deaths: 7 }, viewerKeys: { points: { valueType: "number", defaultValue: 0 } } });
    const channel = harness({ definition: withCondition("state.deaths"), state });
    expect(await channel.executor.run(job("c"), false)).toMatchObject({ nodeId: "act" });
    // The raider has no points yet, so they read the default (0).
    const viewer = harness({ definition: withCondition("viewer.points"), state });
    expect(await viewer.executor.run(job("c"), false)).toMatchObject({ nodeId: "end" });
    await state.viewer.set(IDS.user, "points", { id: "67890", name: null }, 9, "op");
    expect(await viewer.executor.run(job("c"), false)).toMatchObject({ nodeId: "act" });
  });

  test("in a test run, a check sees what an earlier step would have saved; a real run reads what is saved", async () => {
    const { state } = fakeState({ channel: { open: false } });
    const def = readDefinition({
      ...definition,
      nodes: [
        ...definition.nodes.map((n) => (n.id === "c" ? { ...n, config: { when: { field: "state.open", op: "eq", value: true } } } : n)),
        { id: "flip", type: "state.channel_update", config: { key: "open", action: "flip" } },
      ],
      edges: definition.edges.flatMap((e) => (e.to === "c" ? [{ ...e, to: "flip" }, { from: "flip", to: "c", kind: "next" as const }] : [e])),
    });
    const h = harness({ definition: def, state });
    const after = { ...job("c"), outputs: { flip: { value: true } } };
    expect(await h.executor.run({ ...after, test: true }, false)).toMatchObject({ nodeId: "act" });
    expect(await h.executor.run(after, false)).toMatchObject({ nodeId: "end" });
  });

  test("a retried check goes the same way when the value changed in between", async () => {
    const { state } = fakeState({ channel: { deaths: 7 } });
    const kept = new Map<string, Awaited<ReturnType<StepResults["get"]>>>();
    const stepResults: StepResults = {
      get: async (runId, seq) => kept.get(`${runId}:${seq}`) ?? null,
      save: async (runId, seq, result) => void kept.set(`${runId}:${seq}`, result),
    };
    const def = readDefinition({
      ...definition,
      nodes: definition.nodes.map((n) => (n.id === "c" ? { ...n, config: { when: { field: "state.deaths", op: "gte", value: 5 } } } : n)),
    });
    const h = harness({ definition: def, state, stepResults });
    expect(await h.executor.run(job("c"), false)).toMatchObject({ nodeId: "act" });
    await state.channel.set(IDS.user, "deaths", 0, "op");
    expect(await h.executor.run(job("c"), false)).toMatchObject({ nodeId: "act" });
    expect(h.logs.map((line) => line.message)).toEqual(["Condition met: Yes", "Condition met: Yes"]);
  });

  test("a value that can't be read fails the step on its last attempt", async () => {
    const { state } = fakeState();
    state.channel.get = async () => {
      throw new Error("db down");
    };
    const def = readDefinition({
      ...definition,
      nodes: definition.nodes.map((n) => (n.id === "c" ? { ...n, config: { when: { field: "state.deaths", op: "gte", value: 5 } } } : n)),
    });
    expect(harness({ definition: def, state }).executor.run(job("c"), false)).rejects.toThrow("db down");
    const last = harness({ definition: def, state });
    expect(await last.executor.run(job("c"), true)).toMatchObject({ kind: "finished", status: "failed" });
  });
});
