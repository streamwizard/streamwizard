import { expect, test } from "bun:test";
import { editorShortcut } from "./editor-shortcut";

const keys = (key: string, ...held: ("ctrlKey" | "metaKey" | "altKey" | "shiftKey")[]) => ({
  key,
  ctrlKey: held.includes("ctrlKey"),
  metaKey: held.includes("metaKey"),
  altKey: held.includes("altKey"),
  shiftKey: held.includes("shiftKey"),
});

test("Ctrl or Cmd with S saves, with H finds", () => {
  expect(editorShortcut(keys("s", "ctrlKey"))).toBe("save");
  expect(editorShortcut(keys("s", "metaKey"))).toBe("save");
  // Caps Lock.
  expect(editorShortcut(keys("H", "ctrlKey"))).toBe("find");
});

test("striking text through (Ctrl+Shift+S) doesn't save a version", () => {
  expect(editorShortcut(keys("S", "ctrlKey", "shiftKey"))).toBeNull();
});

test("typing and other shortcuts are left alone", () => {
  expect(editorShortcut(keys("s"))).toBeNull();
  expect(editorShortcut(keys("s", "ctrlKey", "altKey"))).toBeNull();
  expect(editorShortcut(keys("b", "ctrlKey"))).toBeNull();
});
