import { describe, expect, test } from "bun:test";
import type { WorkflowRunMessage } from "@repo/workflows/messages";
import { applyRunMessage, type CardOutcomes } from "./try-it-outcomes";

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
