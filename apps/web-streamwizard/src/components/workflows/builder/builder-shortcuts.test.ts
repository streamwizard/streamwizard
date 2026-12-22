import { describe, expect, test } from "bun:test";
import { builderShortcut } from "./builder-shortcuts";

const press = (key: string, extra: Partial<Parameters<typeof builderShortcut>[0]> = {}) => ({
  key,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  defaultPrevented: false,
  ...extra,
});

describe("builderShortcut", () => {
  test("Delete and Backspace remove a step from the canvas only", () => {
    for (const key of ["Delete", "Backspace"]) {
      expect(builderShortcut(press(key), "canvas", false)).toBe("remove");
      // A dropdown button or the On/Off switch.
      expect(builderShortcut(press(key), "elsewhere", false)).toBeNull();
      expect(builderShortcut(press(key), "typing", false)).toBeNull();
      expect(builderShortcut(press(key), "canvas", true)).toBeNull();
    }
  });

  test("Backspace still works when the canvas library already prevented it", () => {
    expect(builderShortcut(press("Backspace", { defaultPrevented: true }), "canvas", false)).toBe("remove");
  });

  test("Escape closes one thing at a time", () => {
    expect(builderShortcut(press("Escape"), "canvas", false)).toBe("deselect");
    expect(builderShortcut(press("Escape"), "elsewhere", false)).toBe("deselect");
    expect(builderShortcut(press("Escape", { defaultPrevented: true }), "elsewhere", false)).toBeNull();
    expect(builderShortcut(press("Escape"), "elsewhere", true)).toBeNull();
    expect(builderShortcut(press("Escape"), "typing", false)).toBeNull();
  });

  test("Ctrl+Z and Cmd+Z undo, but not in a text box or behind a dialog", () => {
    expect(builderShortcut(press("z", { ctrlKey: true }), "elsewhere", false)).toBe("undo");
    expect(builderShortcut(press("Z", { metaKey: true }), "canvas", false)).toBe("undo");
    expect(builderShortcut(press("z", { ctrlKey: true, shiftKey: true }), "canvas", false)).toBeNull();
    expect(builderShortcut(press("z", { ctrlKey: true }), "typing", false)).toBeNull();
    expect(builderShortcut(press("z", { ctrlKey: true }), "elsewhere", true)).toBeNull();
    expect(builderShortcut(press("z"), "canvas", false)).toBeNull();
  });
});
