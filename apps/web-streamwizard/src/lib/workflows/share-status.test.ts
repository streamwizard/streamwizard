import { expect, test } from "bun:test";
import { shareStatus } from "@/lib/workflows/share-status";

test("where a workflow stands in the library", () => {
  const state = (version: number | null, pendingVersion: number | null, reviewNote: string | null) => ({ version, pendingVersion, reviewNote });
  expect(shareStatus(undefined)).toBeNull();
  expect(shareStatus(state(null, 1, null))).toBe("waiting");
  expect(shareStatus(state(1, null, null))).toBe("live");
  expect(shareStatus(state(1, 2, null))).toBe("live_change_waiting");
  expect(shareStatus(state(1, null, "Too vague"))).toBe("live_change_refused");
  // Refused the first time, or taken out later.
  expect(shareStatus(state(null, null, "Too vague"))).toBe("refused");
});
