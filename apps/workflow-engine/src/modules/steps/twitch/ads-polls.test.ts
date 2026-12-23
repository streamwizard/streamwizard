import { describe, expect, test } from "bun:test";
import { runAdHandler } from "./ads";
import { endPollHandler, endPredictionHandler, pickOutcome } from "./end-poll";
import { ctx, httpError, scope, servicesWith } from "./test-kit";

const outcomes = [
  { id: "o1", title: "Yes" },
  { id: "o2", title: "No" },
] as never[];

describe("ads", () => {
  test("runs the picked length and gives when the next may run; offline or too soon is a skip", async () => {
    const lengths: number[] = [];
    const ok = servicesWith({ ads: { startCommercial: async (n: number) => (lengths.push(n), { length: n, retry_after: 480 }) } });
    expect(await runAdHandler.run({ config: { seconds: "90" }, scope, ctx, services: ok })).toMatchObject({ ok: true, outputs: { nextAdInSeconds: 480 } });
    expect(lengths).toEqual([90]);
    const refused = servicesWith({ ads: { startCommercial: async () => Promise.reject(httpError(400)) } });
    expect(await runAdHandler.run({ config: { seconds: "30" }, scope, ctx, services: refused })).toMatchObject({ skip: expect.stringContaining("not live") });
  });
});

describe("ending polls and predictions", () => {
  test("ends the running poll; none running is a skip", async () => {
    const ended: unknown[] = [];
    const services = servicesWith({
      polls: { getLatestPoll: async () => ({ id: "p1", status: "ACTIVE" }), endPoll: async (...args: unknown[]) => void ended.push(args) },
    });
    await endPollHandler.run({ config: { show: "results" }, scope, ctx, services });
    expect(ended).toEqual([["p1", "TERMINATED"]]);
    const none = servicesWith({ polls: { getLatestPoll: async () => ({ id: "p0", status: "COMPLETED" }) } });
    expect(await endPollHandler.run({ config: { show: "hide" }, scope, ctx, services: none })).toEqual({ skip: "There was no poll running." });
  });

  test("a winner is the outcome with that name before it's a number", async () => {
    const scores = [{ id: "o5", title: "5" }, { id: "o1", title: "1" }] as never[];
    expect(pickOutcome(scores, "1")).toMatchObject({ id: "o1" });
    expect(pickOutcome(scores, "2")).toMatchObject({ id: "o1" });
    const services = servicesWith({ predictions: { getLatestPrediction: async () => ({ id: "pr1", status: "LOCKED", outcomes: scores }) } });
    const nobody = await endPredictionHandler.run({ config: { action: "resolve", winner: "{{ event.from.name }}" }, scope, ctx, services });
    expect(nobody).toEqual({ skip: `None of the outcomes is "SampleViewer". Use an outcome's name or its number.` });
  });

  test("the winner by name or number pays out that outcome", async () => {
    expect(pickOutcome(outcomes, "no")).toMatchObject({ id: "o2" });
    expect(pickOutcome(outcomes, "1")).toMatchObject({ id: "o1" });
    expect(pickOutcome(outcomes, "maybe")).toBeUndefined();
    const ended: unknown[] = [];
    const services = servicesWith({
      predictions: {
        getLatestPrediction: async () => ({ id: "pr1", status: "LOCKED", outcomes }),
        endPrediction: async (...args: unknown[]) => void ended.push(args),
      },
    });
    await endPredictionHandler.run({ config: { action: "resolve", winner: "Yes" }, scope, ctx, services });
    expect(ended).toEqual([["pr1", "RESOLVED", "o1"]]);
  });
});
