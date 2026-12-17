import { describe, expect, test } from "bun:test";
import { definitionWithTrigger } from "@repo/workflows/definition/edit";
import { useWorkflowBuilderStore } from "./workflow-builder-store";

const store = () => useWorkflowBuilderStore.getState();

describe("dirty follows what was saved", () => {
  test("undoing back to the saved workflow is clean again", () => {
    store().load("Raid", definitionWithTrigger("twitch.raid"));
    expect(store().dirty).toBe(false);
    store().insertAt({ from: "trigger", kind: "next" }, "flow.wait");
    expect(store().dirty).toBe(true);
    store().undo();
    expect(store().dirty).toBe(false);
  });

  test("a name changed and changed back is clean; a save makes the current state the baseline", () => {
    store().load("Raid", definitionWithTrigger("twitch.raid"));
    store().setName("Raid!");
    expect(store().dirty).toBe(true);
    store().setName("Raid");
    expect(store().dirty).toBe(false);

    store().insertAt({ from: "trigger", kind: "next" }, "flow.wait");
    store().markSaved();
    expect(store().dirty).toBe(false);
    store().undo();
    expect(store().dirty).toBe(true);
  });
});

test("a + aims the list and leaves the settings; picking a step selects it", () => {
  store().load("Raid", definitionWithTrigger("twitch.raid"));
  store().select("trigger");
  store().openPicker({ mode: "step", at: { from: "trigger", kind: "next" } });
  expect(store().selectedId).toBeNull();
  store().pick("flow.wait");
  expect(store().selectedId).not.toBeNull();
});
