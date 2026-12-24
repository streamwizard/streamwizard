import { expect, test } from "bun:test";
import { arrowNudge } from "./arrow-nudge";

const press = (key: string, more = {}) => arrowNudge({ key, shiftKey: false, defaultPrevented: false, ...more });

test("arrows move by a pixel, ten with Shift", () => {
  expect(press("ArrowLeft")).toEqual({ dx: -1, dy: 0 });
  expect(press("ArrowRight", { shiftKey: true })).toEqual({ dx: 10, dy: 0 });
  expect(press("ArrowUp")).toEqual({ dx: 0, dy: -1 });
  expect(press("ArrowDown", { shiftKey: true })).toEqual({ dx: 0, dy: 10 });
  expect(press("a")).toBeNull();
});

test("an arrow the focused slider already used leaves the widget where it is", () => {
  expect(press("ArrowRight", { defaultPrevented: true })).toBeNull();
});
