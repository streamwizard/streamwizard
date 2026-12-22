import { expect, test } from "bun:test";
import { listViews, type ListParams } from "@/lib/cms/list-views";

const ME = "b6790000-0000-4000-8000-000000000001";
const active = (current: ListParams) =>
  listViews(current, ME)
    .filter((view) => view.active)
    .map((view) => view.label);

test("every view's own address marks that view and no other", () => {
  const views = listViews({}, ME);
  expect(views.map((view) => view.label)).toEqual([
    "All",
    "My drafts",
    "Needs review",
    "Scheduled",
    "Changed since publish",
    "Trash",
  ]);
  for (const view of views) {
    const params = Object.fromEntries(new URL(view.href, "http://localhost").searchParams);
    expect(active(params)).toEqual([view.label]);
  }
});

test("another filter leaves the view, except in the trash", () => {
  expect(active({ status: "scheduled", type: "guide" })).toEqual([]);
  expect(active({ status: "draft", author: "someone-else" })).toEqual([]);
  expect(active({ trash: "1", type: "guide" })).toEqual(["Trash"]);
});

test("someone without an author profile has no drafts view", () => {
  expect(listViews({}, null).map((view) => view.label)).not.toContain("My drafts");
});
