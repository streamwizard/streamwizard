import { afterAll, beforeEach, expect, test } from "bun:test";
import { useOverlayStore } from "./overlay-editor-store";
import { makeItem, makeScene } from "./overlay-editor-store.test-kit";

/* Deleting an element a workflow uses asks first. */

const state = () => useOverlayStore.getState();
const ids = () => state().scene?.items.map((i) => i.id);

beforeEach(() => {
  state().setScene(makeScene([makeItem("a", 0), makeItem("b", 1), makeItem("c", 2)]));
  state().setWorkflowUses([{ itemId: "b", workflowName: "Raid hype" }]);
});

// The store is shared with the other test files.
afterAll(() => state().setWorkflowUses([]));

test("an element no workflow uses goes right away", () => {
  state().removeItem("a");
  expect(state().removing).toBeNull();
  expect(ids()).toEqual(["b", "c"]);
});

test("one a workflow uses stays until the streamer says so", () => {
  state().removeItem("b");
  expect(state().removing?.workflows).toEqual(["Raid hype"]);
  expect(ids()).toEqual(["a", "b", "c"]);
  state().answerRemoving(false);
  expect(ids()).toEqual(["a", "b", "c"]);

  state().removeItem("b");
  state().answerRemoving(true);
  expect(state().removing).toBeNull();
  expect(ids()).toEqual(["a", "c"]);
  state().undo();
  expect(ids()).toEqual(["a", "b", "c"]);
});

test("a selection with one of them asks for the whole selection", () => {
  state().setSelectedItems(["a", "b"]);
  state().removeSelectedItems();
  expect(ids()).toEqual(["a", "b", "c"]);
  state().answerRemoving(true);
  expect(ids()).toEqual(["c"]);
  expect(state().selectedItemIds).toEqual([]);
});
