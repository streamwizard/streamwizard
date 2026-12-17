import { describe, expect, test } from "bun:test";
import { listSteps } from "@repo/workflows/catalog/registry";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import { endOfMainPath, filterSteps, groupSteps, slotLabel } from "./step-sheet";

const actions = listSteps().filter((step) => step.kind !== "trigger");
const chat = { message: "hi", sendAs: "bot" };

describe("groupSteps and filterSteps", () => {
  test("one group per provider, in catalog order", () => {
    const groups = groupSteps(actions).map(([label]) => label);
    expect(groups).toEqual(["Twitch", "Overlay", "Flow"]);
  });

  test("every word must match the name, description or group", () => {
    expect(filterSteps(actions, "path").map((s) => s.type)).toEqual(["flow.choose_path"]);
    expect(filterSteps(actions, "chat send").map((s) => s.type)).toContain("twitch.send_chat");
    // The group name counts too: "flow" finds Wait, whose own words don't say it.
    expect(filterSteps(actions, "flow").map((s) => s.type)).toContain("flow.wait");
    expect(filterSteps(actions, "  ")).toHaveLength(actions.length);
    expect(filterSteps(actions, "zzz")).toEqual([]);
  });
});

describe("endOfMainPath", () => {
  test("after the last step, or straight after the trigger", () => {
    const empty = definitionWithTrigger("twitch.raid");
    expect(endOfMainPath(empty)).toEqual({ from: "trigger", kind: "next" });
    const one = insertStep(empty, { from: "trigger", kind: "next" }, "twitch.send_chat", chat);
    expect(endOfMainPath(one.definition)).toEqual({ from: one.nodeId, kind: "next" });
  });

  test("before an End, so the new step still runs", () => {
    const one = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "twitch.send_chat", chat);
    const end = insertStep(one.definition, { from: one.nodeId, kind: "next" }, "flow.end");
    expect(endOfMainPath(end.definition)).toEqual({ from: one.nodeId, kind: "next" });
  });

  test("none once the line splits, or without a trigger", () => {
    const split = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "flow.condition");
    expect(endOfMainPath(split.definition)).toBeNull();
    expect(endOfMainPath({ schemaVersion: 1, nodes: [], edges: [] })).toBeNull();
  });
});

test("slotLabel says where a + is", () => {
  const one = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "twitch.send_chat", chat);
  expect(slotLabel(one.definition, { from: "trigger", kind: "next" })).toBe("after the start");
  expect(slotLabel(one.definition, { from: one.nodeId, kind: "next" })).toBe("after Send chat message");
  const cond = insertStep(one.definition, { from: one.nodeId, kind: "next" }, "flow.condition");
  expect(slotLabel(cond.definition, { from: cond.nodeId, kind: "no" })).toBe("on No of Only if");
});
