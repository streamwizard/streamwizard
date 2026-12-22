import { expect, it } from "bun:test";
import { focusPointOf, objectPosition } from "./focus-point";

it("reads the point an image is stored with", () => {
  expect(focusPointOf({ focus_x: 0, focus_y: 100 })).toEqual({ x: 0, y: 100 });
});

it("takes the middle without a usable one", () => {
  for (const image of [{}, { focus_x: 20 }, { focus_x: "20", focus_y: 20 }, { focus_x: 20, focus_y: 101 }, { focus_x: NaN, focus_y: 1 }])
    expect(focusPointOf(image)).toEqual({ x: 50, y: 50 });
});

it("is a CSS position", () => {
  expect(objectPosition({ x: 20, y: 80 })).toBe("20% 80%");
});
