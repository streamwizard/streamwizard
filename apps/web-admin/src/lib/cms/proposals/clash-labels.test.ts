import { expect, test } from "bun:test";
import { clashLabel } from "./clash-labels";

test("names a part both changed the way the comparison does", () => {
  const section = { kind: "section", id: "1", title: " Install " } as const;
  expect([
    clashLabel({ kind: "field", field: "seoDescription" }, false),
    clashLabel({ kind: "field", field: "body" }, false),
    clashLabel({ kind: "field", field: "body" }, true),
    clashLabel({ kind: "order" }, true),
    clashLabel({ ...section, how: "changed" }, true),
    clashLabel({ ...section, title: "", how: "removed by me" }, true),
    clashLabel({ ...section, how: "removed by them" }, true),
  ]).toEqual([
    "Meta description",
    "Body",
    "Intro",
    "The order of the sections",
    'Section "Install"',
    'Section "Untitled", which was removed since',
    'Section "Install", which the agent takes out',
  ]);
});
