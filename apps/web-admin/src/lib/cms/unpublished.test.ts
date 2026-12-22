import { expect, test } from "bun:test";
import { hasUnpublishedChanges } from "@/lib/cms/unpublished";

const PUBLISHED = "2026-12-22T10:00:00.5+00:00";

test("an edit after the last publish is an unpublished change", () => {
  expect(hasUnpublishedChanges("2026-12-22T10:00:01+00:00", PUBLISHED)).toBe(true);
  expect(hasUnpublishedChanges("2026-12-22T10:00:00.500001+00:00", PUBLISHED)).toBe(true);
});

test("an edit before it is not", () => {
  expect(hasUnpublishedChanges("2026-12-22T10:00:00+00:00", PUBLISHED)).toBe(false);
  expect(hasUnpublishedChanges(PUBLISHED, PUBLISHED)).toBe(false);
});

test("a post that isn't live, or was never edited, has none", () => {
  expect(hasUnpublishedChanges("2026-12-22T10:00:01+00:00", null)).toBe(false);
  expect(hasUnpublishedChanges(null, PUBLISHED)).toBe(false);
});
