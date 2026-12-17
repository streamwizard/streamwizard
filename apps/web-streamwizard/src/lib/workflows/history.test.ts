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
});
