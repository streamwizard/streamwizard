import { expect, test } from "bun:test";
import { afterLifecycleEvent, type ObsLifecycleState } from "./lifecycle-state";

const CRASHED: ObsLifecycleState = { stopReason: "crashed", transition: null };

test("a restart after a crash leaves only the start", () => {
  const starting = afterLifecycleEvent(CRASHED, "starting");
  expect(starting).toEqual({ stopReason: null, transition: "starting" });
  expect(afterLifecycleEvent(starting, "started")).toEqual({ stopReason: null, transition: null });
});

test("a start that fails is a crash again", () => {
  expect(afterLifecycleEvent(afterLifecycleEvent(CRASHED, "starting"), "error")).toEqual(CRASHED);
});

test.each([
  ["stopped", "clean"],
  ["error", "crashed"],
  ["deleted", "deleted"],
] as const)("%s ends a stop that was under way", (action, stopReason) => {
  const stopping = afterLifecycleEvent({ stopReason: null, transition: null }, "stopping");
  expect(stopping.transition).toBe("stopping");
  expect(afterLifecycleEvent(stopping, action)).toEqual({ stopReason, transition: null });
});
