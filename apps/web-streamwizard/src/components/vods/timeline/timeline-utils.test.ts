import { describe, expect, test } from "bun:test";
import { seekTimeForKey } from "./timeline-utils";

describe("seekTimeForKey", () => {
  test("arrows move five seconds, page keys a minute", () => {
    expect(seekTimeForKey("ArrowRight", 100.4, 600)).toBe(105);
    expect(seekTimeForKey("ArrowLeft", 100.4, 600)).toBe(95);
    expect(seekTimeForKey("PageUp", 100, 600)).toBe(160);
    expect(seekTimeForKey("PageDown", 100, 600)).toBe(40);
  });

  test("stays inside the VOD", () => {
    expect(seekTimeForKey("ArrowLeft", 2, 600)).toBe(0);
    expect(seekTimeForKey("PageUp", 590, 600)).toBe(600);
    expect(seekTimeForKey("Home", 100, 600)).toBe(0);
    expect(seekTimeForKey("End", 100, 600)).toBe(600);
  });

  test("leaves other keys alone", () => {
    expect(seekTimeForKey("Tab", 100, 600)).toBeNull();
    expect(seekTimeForKey("a", 100, 600)).toBeNull();
  });
});
