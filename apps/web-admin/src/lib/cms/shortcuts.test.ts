import { expect, test } from "bun:test";
import { describeShortcut, isShortcut, SHORTCUTS, type ShortcutName } from "./shortcuts";

type Held = "ctrlKey" | "metaKey" | "altKey" | "shiftKey";
const press = (key: string, ...held: Held[]) => ({
  key,
  ctrlKey: held.includes("ctrlKey"),
  metaKey: held.includes("metaKey"),
  altKey: held.includes("altKey"),
  shiftKey: held.includes("shiftKey"),
});
const NAMES = Object.keys(SHORTCUTS) as ShortcutName[];

test("a Mac shows its symbols in the order its menus have them, everything else shows words", () => {
  const texts = (...names: ShortcutName[]) =>
    names.map((name) => [describeShortcut(name, false).text, describeShortcut(name, true).text]);
  expect(texts("save", "find", "strike", "h2", "moveUp", "delete", "bars", "submit", "addBlock")).toEqual([
    ["Ctrl S", "⌘S"],
    ["Ctrl H", "⇧⌘H"],
    ["Ctrl Shift S", "⇧⌘S"],
    ["Ctrl Alt 2", "⌥⌘2"],
    ["Alt Shift ↑", "⌥⇧↑"],
    ["Alt Shift Backspace", "⌥⇧⌫"],
    ["Alt F10", "⌥F10"],
    ["Ctrl Enter", "⌘↩"],
    ["/", "/"],
  ]);
});

test("a screen reader gets words, and the names the standard has for aria-keyshortcuts", () => {
  expect(describeShortcut("strike", false)).toMatchObject({ spoken: "Control Shift S", aria: "Control+Shift+S" });
  expect(describeShortcut("strike", true)).toMatchObject({ spoken: "Shift Command S", aria: "Shift+Meta+S" });
  expect(describeShortcut("moveUp", true)).toMatchObject({ spoken: "Option Shift Up arrow", aria: "Alt+Shift+ArrowUp" });
  for (const mac of [true, false])
    for (const name of NAMES) {
      const { spoken, aria } = describeShortcut(name, mac);
      expect(spoken).toMatch(/^[A-Za-z0-9 ]+$/);
      expect(aria).toMatch(/^((Control|Meta|Alt|Shift)\+)*([A-Z0-9/]|F10|Arrow(Up|Down)|Backspace|Enter)$/);
    }
});

test("no two shortcuts share their keys", () => {
  for (const mac of [true, false]) {
    const texts = NAMES.map((name) => describeShortcut(name, mac).text);
    expect(new Set(texts).size).toBe(texts.length);
  }
});

test("Ctrl or Cmd with S saves, also with Caps Lock on", () => {
  for (const mac of [true, false]) {
    expect(isShortcut(press("s", "ctrlKey"), "save", mac)).toBe(true);
    expect(isShortcut(press("S", "metaKey"), "save", mac)).toBe(true);
  }
});

test("find is Ctrl+H, and on a Mac the one key it can be", () => {
  expect(isShortcut(press("h", "ctrlKey"), "find", false)).toBe(true);
  expect(isShortcut(press("h", "metaKey", "shiftKey"), "find", true)).toBe(true);
  // There it deletes a character, in every text field.
  expect(isShortcut(press("h", "ctrlKey"), "find", true)).toBe(false);
});

test("commenting is by the key, not by what Option makes it type on a Mac", () => {
  const typed = { ...press("µ", "metaKey", "altKey"), keyCode: 77 };
  expect(isShortcut(typed, "comment", true)).toBe(true);
  expect(isShortcut(press("m", "ctrlKey", "altKey"), "comment", false)).toBe(true);
  // AltGr counts as Ctrl and Alt, and is how a µ is typed on some keyboards.
  expect(isShortcut({ ...press("µ", "ctrlKey", "altKey"), keyCode: 77 }, "comment", false)).toBe(false);
});

test("typing and other shortcuts are left alone", () => {
  expect(isShortcut(press("s"), "save", false)).toBe(false);
  expect(isShortcut(press("b", "ctrlKey"), "save", false)).toBe(false);
  expect(isShortcut(press("s", "ctrlKey", "altKey"), "save", false)).toBe(false);
  // Strikes text through.
  expect(isShortcut(press("S", "ctrlKey", "shiftKey"), "save", false)).toBe(false);
});
