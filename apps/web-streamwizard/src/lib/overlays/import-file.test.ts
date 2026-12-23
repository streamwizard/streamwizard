import { describe, expect, test } from "bun:test";
import { OVERLAY_EXPORT_KIND, OVERLAY_EXPORT_SCHEMA_VERSION } from "@/schemas/overlay-export";
import { widgetsInOverlayFile } from "./import-file";

const file = (widgets: unknown) =>
  JSON.stringify({ kind: OVERLAY_EXPORT_KIND, schemaVersion: OVERLAY_EXPORT_SCHEMA_VERSION, items: [], widgets });

describe("widgetsInOverlayFile", () => {
  test("names every widget whose code comes with the file", () => {
    expect(widgetsInOverlayFile(file([{ ref: "widget-0", name: "Chat box", js: "x()" }, { ref: "widget-1", name: "Goal" }]))).toEqual([
      "Chat box",
      "Goal",
    ]);
  });

  test("a widget without a usable name still counts", () => {
    expect(widgetsInOverlayFile(file([{ js: "x()" }, { name: "  " }, null]))).toEqual([
      "Untitled widget",
      "Untitled widget",
      "Untitled widget",
    ]);
  });

  test("a file without custom widgets needs no question", () => {
    expect(widgetsInOverlayFile(file([]))).toEqual([]);
    expect(widgetsInOverlayFile(file(undefined))).toEqual([]);
  });

  test("a file that can't be read is left to the server's own message", () => {
    for (const text of ["", "{not json", "[]", "null", '"text"', file("nope")]) expect(widgetsInOverlayFile(text)).toEqual([]);
  });
});
