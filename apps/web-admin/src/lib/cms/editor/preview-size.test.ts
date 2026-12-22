import { describe, expect, test } from "bun:test";
import { frameBox } from "./preview-size";

const pane = { width: 640, height: 800 };

describe("frameBox", () => {
  test("desktop is a 1280 px page, scaled down until it fits", () => {
    const box = frameBox("desktop", pane);
    expect(box).toEqual({ width: 1280, height: 1600, scale: 0.5, left: 0 });
  });

  test("phone is a 390 px page at its real size, in the middle", () => {
    expect(frameBox("phone", pane)).toEqual({ width: 390, height: 800, scale: 1, left: 125 });
  });

  test("never enlarges a page, and shrinks a phone in a pane narrower than that", () => {
    expect(frameBox("desktop", { width: 1600, height: 800 })).toEqual({
      width: 1280,
      height: 800,
      scale: 1,
      left: 160,
    });
    expect(frameBox("phone", { width: 195, height: 800 })).toEqual({ width: 390, height: 1600, scale: 0.5, left: 0 });
  });

  test("fills the pane when it should fit, and while the pane has no size", () => {
    expect(frameBox("fit", pane)).toBeNull();
    expect(frameBox("desktop", null)).toBeNull();
    expect(frameBox("desktop", { width: 0, height: 0 })).toBeNull();
  });
});
