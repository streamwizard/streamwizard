import { describe, expect, test } from "bun:test";
import { planTryIt } from "./try-it-plan";

const clean = { dirty: false, enabled: true, issues: [], needsReconnect: false, warningSeen: true };
const edited = { ...clean, dirty: true };
const unfinished = { code: "invalid_config" as const, message: '"Send a chat message" is missing a setting.', nodeId: "a" };

describe("planTryIt", () => {
  test("unsaved edits always ask first, also once the session's warning was seen", () => {
    expect(planTryIt(edited)).toEqual({ next: "confirm", savesFirst: true });
    expect(planTryIt({ ...edited, warningSeen: false })).toEqual({ next: "confirm", savesFirst: true });
    expect(planTryIt({ ...edited, enabled: false })).toEqual({ next: "confirm", savesFirst: true });
  });

  test("an unfinished step stops it and says what is missing", () => {
    expect(planTryIt({ ...edited, issues: [unfinished] })).toEqual({ next: "stop", message: unfinished.message });
    expect(planTryIt({ ...edited, enabled: false, warningSeen: false, issues: [unfinished] }).next).toBe("stop");
  });

  test("a live workflow isn't switched off by the save a test needs", () => {
    expect(planTryIt({ ...edited, needsReconnect: true }).next).toBe("stop");
    expect(planTryIt({ ...edited, needsReconnect: true, enabled: false }).next).toBe("confirm");
  });

  test("with nothing to save it warns once per session and then just runs", () => {
    expect(planTryIt({ ...clean, warningSeen: false })).toEqual({ next: "confirm", savesFirst: false });
    expect(planTryIt(clean)).toEqual({ next: "run" });
    expect(planTryIt({ ...clean, issues: [unfinished], needsReconnect: true })).toEqual({ next: "run" });
  });
});
