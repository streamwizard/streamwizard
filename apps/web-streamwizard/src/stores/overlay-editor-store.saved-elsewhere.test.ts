import { beforeEach, expect, test } from "bun:test";
import { useOverlayStore } from "./overlay-editor-store";
import { makeItem, makeScene } from "./overlay-editor-store.test-kit";

/* Elements another tab added, as the editor sees them after a save. */

const store = () => useOverlayStore.getState();
const ids = () => store().scene?.items.map((i) => i.id);

beforeEach(() => store().setScene(makeScene([makeItem("a", 1), makeItem("b", 2)])));

test("the ids it knows are the saved ones, whatever is deleted or added since", () => {
  store().removeItem("a");
  expect(ids()).toEqual(["b"]);
  expect(store().savedIds).toEqual(["a", "b"]);
});

test("an element a save brought in from elsewhere survives an undo of older edits", () => {
  store().removeItem("a");
  store().setScene(makeScene([makeItem("b", 2), makeItem("elsewhere", 3)]), { idMap: {} });
  expect(store().savedIds).toEqual(["b", "elsewhere"]);
  store().undo();
  expect(ids()?.sort()).toEqual(["a", "b", "elsewhere"]);
});
