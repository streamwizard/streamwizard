import { describe, expect, test } from "bun:test";
import { buildEvents } from "./server-events";

// SWIRL-506: a switch skipped because the user picked a scene is info, not a problem.

const decision = (reason: string, detail: string | null) => ({
  time: "2026-12-18T12:00:00.000Z",
  outcome: "skipped",
  reason,
  fromScene: "Live",
  toScene: "BRB",
  detail,
  error: null,
  sessionId: null,
});

const build = (...decisions: ReturnType<typeof decision>[]) =>
  buildEvents({ rows: null, feed: null, decisions, streamSwitches: null, obsEvents: null, apiErrors: null }).map((e) => [e.title, e.problem, e.tag]);

describe("skipped switches", () => {
  test("the user switched (override, scene_guard, manual): info", () => {
    expect(build(decision("override", "hold; x"), decision("auto_fallback", "scene_guard; x"), decision("auto_offline", "manual; x"))).toEqual(
      Array(3).fill(["Switch skipped (user switched): Live to BRB", false, "switch:skipped_user"]),
    );
  });

  test("held back from an automatic switch: still a problem", () => {
    expect(build(decision("auto_offline", "hold; kbps 0"), decision("auto_fallback", "hold; x"))).toEqual(
      Array(2).fill(["Switch skipped: Live to BRB", true, "switch:skipped"]),
    );
  });
});
