import { afterEach, expect, setSystemTime, test } from "bun:test";
import { leaveForEditor, takeHandoff, type Handoff } from "@/lib/cms/editor/handoff";

const DISCARDED: Handoff = { kind: "discarded", keptRevisionId: null, notes: [] };
afterEach(() => void setSystemTime());

test("is for one post, one time, and for who asks for it", () => {
  leaveForEditor("a", DISCARDED);
  expect(takeHandoff("b", "discarded")).toBeNull();
  expect(takeHandoff("a", "part")).toBeNull();
  expect(takeHandoff("a", "discarded")).toEqual(DISCARDED);
  expect(takeHandoff("a", "discarded")).toBeNull();
});

test("doesn't wait for an editor that opens much later", () => {
  setSystemTime(new Date("2026-12-20T10:00:00Z"));
  leaveForEditor("a", DISCARDED);
  setSystemTime(new Date("2026-12-20T10:02:00Z"));
  expect(takeHandoff("a", "discarded")).toBeNull();
});
