import { describe, expect, test } from "bun:test";
import type { WorkflowRunMessage } from "@repo/workflows/messages";
import { applyRunMessage, type CardOutcomes, followTestRun, formatCountdown, NO_TEST_RUN, nextTestRun, type TestRun, waitSecondsLeft } from "./try-it-outcomes";

const base = { runId: "11111111-1111-1111-1111-111111111111", workflowId: "22222222-2222-2222-2222-222222222222", test: true };
const step = (nodeId: string, seq: number): WorkflowRunMessage => ({ ...base, kind: "step", seq, nodeId, outcome: "ok", message: null });
const finished = (status: "succeeded" | "cancelled"): WorkflowRunMessage => ({ ...base, kind: "finished", status, error: null });
const isWait = (nodeId: string) => nodeId === "wait";

describe("applyRunMessage", () => {
  test("shows a Wait as waiting until the next step logs", () => {
    let outcomes: CardOutcomes = new Map();
    outcomes = applyRunMessage(outcomes, step("wait", 1), isWait);
    expect(outcomes.get("wait")?.outcome).toBe("waiting");
    outcomes = applyRunMessage(outcomes, step("chat", 2), isWait);
    expect(outcomes.get("wait")?.outcome).toBe("ok");
    expect(outcomes.get("chat")?.outcome).toBe("ok");
  });

  test("a Wait at the end is done when the run succeeds, and unmarked when it was stopped", () => {
    const waiting = applyRunMessage(new Map(), step("wait", 1), isWait);
    expect(applyRunMessage(waiting, finished("succeeded"), isWait).get("wait")?.outcome).toBe("ok");
    expect(applyRunMessage(waiting, finished("cancelled"), isWait).has("wait")).toBe(false);
  });
});

describe("followTestRun", () => {
  const OLD = "33333333-3333-4333-8333-333333333333";
  const NEW = "44444444-4444-4444-8444-444444444444";
  const of = (runId: string, message: WorkflowRunMessage): WorkflowRunMessage => ({ ...message, runId });
  const follow = (run: TestRun, ...messages: WorkflowRunMessage[]) => messages.reduce((r, m) => followTestRun(r, m, isWait), run);
  const cards = (run: TestRun) => [...run.outcomes.keys()];

  test("one run fills the cards step by step", () => {
    const run = follow(NO_TEST_RUN, of(OLD, step("chat", 1)), of(OLD, step("wait", 2)));
    expect(cards(run)).toEqual(["chat", "wait"]);
    expect(run.outcomes.get("wait")?.outcome).toBe("waiting");
  });

  test("after a second Try it, late messages of the first are ignored, also before the second is heard of", () => {
    const first = follow(NO_TEST_RUN, of(OLD, step("wait", 1)));
    const pressed = nextTestRun(first);
    expect(cards(pressed)).toEqual([]);
    expect(follow(pressed, of(OLD, step("chat", 2)))).toBe(pressed);

    const second = follow(pressed, of(NEW, step("wait", 1)));
    expect(follow(second, of(OLD, step("chat", 2)), of(OLD, finished("succeeded")))).toBe(second);
    expect(second.outcomes.get("wait")?.outcome).toBe("waiting");
  });

  test("a second Try it before the first was heard of: the cards end up on the second", () => {
    const pressed = nextTestRun(nextTestRun(NO_TEST_RUN));
    const run = follow(pressed, of(OLD, step("old-step", 1)), of(NEW, step("new-step", 1)), of(OLD, step("old-step-2", 2)));
    expect(run.runId).toBe(NEW);
    expect(cards(run)).toEqual(["new-step"]);
  });

  test("a replay or a test from another tab takes the cards over too", () => {
    const run = follow(NO_TEST_RUN, of(OLD, step("a", 1)), of(NEW, step("b", 1)), of(OLD, finished("cancelled")));
    expect(run.runId).toBe(NEW);
    expect(cards(run)).toEqual(["b"]);
  });

  test("the last message of the run on the cards is not an ignored one", () => {
    const run = follow(NO_TEST_RUN, of(OLD, step("chat", 1)));
    expect(follow(run, of(OLD, finished("succeeded")))).not.toBe(run);
  });
});

describe("Wait countdown", () => {
  test("counts down whole seconds from when the Wait started, and stops at 0", () => {
    const outcomes = applyRunMessage(new Map(), step("wait", 1), isWait, 10_000);
    expect(outcomes.get("wait")?.at).toBe(10_000);
    expect(waitSecondsLeft(30, 10_000, 10_000)).toBe(30);
    expect(waitSecondsLeft(30, 10_000, 14_500)).toBe(26);
    expect(waitSecondsLeft(30, 10_000, 99_000)).toBe(0);
  });

  test("reads as m:ss, or h:mm:ss past an hour", () => {
    expect(formatCountdown(5)).toBe("0:05");
    expect(formatCountdown(750)).toBe("12:30");
    expect(formatCountdown(3723)).toBe("1:02:03");
  });
});

test("a step's note comes along, so its card can open the longer explanation", () => {
  const skipped: WorkflowRunMessage = { ...base, kind: "step", seq: 1, nodeId: "marker", outcome: "skipped", message: "Markers only work while you're live.", note: "marker_not_live" };
  expect(applyRunMessage(new Map(), skipped, isWait).get("marker")?.note).toBe("marker_not_live");
});
