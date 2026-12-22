import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReadinessItem } from "@/lib/cms/publish/readiness";
import { ReadinessList } from "./readiness-list";

const textOf = (items: ReadinessItem[]) =>
  renderToStaticMarkup(createElement(ReadinessList, { items })).replace(/<[^>]+>/g, "");

describe("ReadinessList", () => {
  test.each(["error", "warning"] as const)("names the guide section of an %s", (severity) => {
    expect(textOf([{ severity, message: "The table has no header row.", section: 2 }])).toBe(
      "Section 3: The table has no header row.",
    );
  });

  test("leaves the section out for the post as a whole", () => {
    expect(textOf([{ severity: "warning", message: "Add a summary." }])).toBe("Add a summary.");
  });
});
