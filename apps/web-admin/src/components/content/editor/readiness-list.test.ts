import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReadinessItem } from "@repo/cms/publish/readiness";
import { ReadinessList } from "./readiness-list";

const show = (item: Partial<ReadinessItem>) =>
  renderToStaticMarkup(
    createElement(ReadinessList, {
      items: [{ code: "table_without_header", severity: "error", message: "No header row.", place: null, ...item }],
      onJump: () => {},
    }),
  );
const textOf = (item: Partial<ReadinessItem>) => show(item).replace(/<[^>]+>/g, "");

describe("ReadinessList", () => {
  test.each(["error", "warning"] as const)("names the guide section of an %s", (severity) => {
    const place: ReadinessItem["place"] = { kind: "block", section: 2, path: [0], node: "table" };
    expect(textOf({ severity, place })).toBe("Section 3: No header row.");
  });

  test("leaves the section out for the post as a whole", () => {
    expect(textOf({ place: { kind: "field", field: "summary" } })).toBe("No header row.");
  });

  test("only what has a place can be clicked", () => {
    expect(show({ place: { kind: "field", field: "summary" } })).toContain("<button");
    expect(show({ place: null })).not.toContain("<button");
  });
});
