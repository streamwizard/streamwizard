import { describe, expect, test } from "bun:test";
import { sceneSavedAt, sceneVersion } from "./scene-version";

const T1 = "2026-01-01T10:00:00.12+00:00";
const T2 = "2026-01-01T12:00:00.123456+00:00";
const stored = {
  scene: { width: 1920, height: 1080, updated_at: T1 },
  items: [
    { id: "a", updated_at: T1 },
    { id: "b", updated_at: T1 },
  ],
  groups: [
    { id: "g1", parent_group_id: null, label: "One" },
    { id: "g2", parent_group_id: "g1", label: "Two" },
  ],
};

describe("sceneVersion", () => {
  test("doesn't depend on the order the rows come back in", () => {
    expect(sceneVersion({ ...stored, items: stored.items.toReversed(), groups: stored.groups.toReversed() })).toBe(
      sceneVersion(stored),
    );
  });

  test("stays the same when only the scene row was touched, as by a rename", () => {
    expect(sceneVersion({ ...stored, scene: { ...stored.scene, updated_at: T2 } })).toBe(sceneVersion(stored));
  });

  test.each([
    ["the size", { ...stored, scene: { ...stored.scene, width: 1280 } }],
    ["an item was written", { ...stored, items: [stored.items[0]!, { id: "b", updated_at: T2 }] }],
    ["an item was added", { ...stored, items: [...stored.items, { id: "c", updated_at: T1 }] }],
    ["an item was removed", { ...stored, items: stored.items.slice(0, 1) }],
    ["a group was renamed", { ...stored, groups: [stored.groups[0]!, { ...stored.groups[1]!, label: "Three" }] }],
    ["a group was moved", { ...stored, groups: [stored.groups[0]!, { ...stored.groups[1]!, parent_group_id: null }] }],
  ])("changes with %s", (_what, changed) => {
    expect(sceneVersion(changed)).not.toBe(sceneVersion(stored));
  });
});

test("a scene was last saved when its newest item was", () => {
  expect(sceneSavedAt(stored)).toBe(T1);
  expect(sceneSavedAt({ ...stored, items: [{ id: "a", updated_at: T2 }, { id: "b", updated_at: T1 }] })).toBe(T2);
});
