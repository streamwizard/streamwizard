import { describe, expect, test } from "bun:test";
import { getStep } from "@repo/workflows/catalog/registry";
import type { TriggerDef } from "@repo/workflows/catalog/types";
import { toRunHistory } from "./history";

const raid = (getStep("twitch.raid") as TriggerDef).sample;

function row(overrides: Partial<Parameters<typeof toRunHistory>[0][number]> = {}) {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    status: "succeeded",
    error: null,
    is_test: false,
    started_at: "2026-12-17T10:00:00Z",
    finished_at: "2026-12-17T10:00:01Z",
    trigger_event: raid,
    workflow_run_steps: [{ seq: 1, node_id: "n2", step_type: "twitch.send_chat", outcome: "ok", message: null }],
    ...overrides,
  } as Parameters<typeof toRunHistory>[0][number];
}

describe("toRunHistory", () => {
  test("describes the event and names each step by its label", () => {
    const [item] = toRunHistory([row()]);
    expect(item?.what).toStartWith("Raid from ");
    expect(item?.steps[0]?.label).toBe(getStep("twitch.send_chat")?.label as string);
  });

  test("falls back to plain words for an unreadable event and a removed step", () => {
    const [item] = toRunHistory([
      row({ trigger_event: { nope: true }, workflow_run_steps: [{ seq: 1, node_id: "n9", step_type: "gone.step", outcome: "failed", message: "x" }] }),
    ]);
    expect(item?.what).toBe("An event");
    expect(item?.steps[0]?.label).toBe("A removed step");
  });

  test("shows a Wait the run is still on as waiting, and as done once the run moved on", () => {
    const wait = { seq: 1, node_id: "w", step_type: "flow.wait", outcome: "ok", message: "5 s" };
    const chat = { seq: 2, node_id: "n2", step_type: "twitch.send_chat", outcome: "ok", message: null };
    expect(toRunHistory([row({ status: "running", workflow_run_steps: [wait] })])[0]?.steps[0]?.outcome).toBe("waiting");
    expect(toRunHistory([row({ status: "running", workflow_run_steps: [wait, chat] })])[0]?.steps[0]?.outcome).toBe("ok");
    expect(toRunHistory([row({ status: "succeeded", workflow_run_steps: [wait] })])[0]?.steps[0]?.outcome).toBe("ok");
  });

  test("says why a run failed, or which step didn't work", () => {
    const failed = { seq: 1, node_id: "n2", step_type: "twitch.send_chat", outcome: "failed", message: "Twitch said no." };
    const problem = (overrides: Parameters<typeof row>[0]) => toRunHistory([row(overrides)])[0]?.problem;
    expect(problem({})).toBeNull();
    expect(problem({ status: "failed", error: "Too long." })).toBe("Too long.");
    expect(problem({ workflow_run_steps: [failed] })).toBe("Send chat message: Twitch said no.");
    expect(problem({ status: "failed" })).toBe("It stopped before it was done.");
  });
});
