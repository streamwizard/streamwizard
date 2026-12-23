import { describe, expect, it } from "bun:test";
import { clipDateParams, withClipFilters } from "./clip-filter-params";

describe("withClipFilters", () => {
  it("goes back to the first page when a filter changes", () => {
    expect(withClipFilters("page=5&sort=views", { game_id: "123" })).toBe("sort=views&game_id=123");
  });

  it("goes back to the first page when a filter is removed", () => {
    expect(withClipFilters("game_id=123&page=2&per_page=50", { game_id: null })).toBe("per_page=50");
  });

  it("keeps the page when nothing changes", () => {
    expect(withClipFilters("game_id=123&page=2", { game_id: "123" })).toBe("game_id=123&page=2");
  });

  it("treats empty text as no filter", () => {
    expect(withClipFilters("search_query=boss", { search_query: "" })).toBe("");
  });
});

describe("clipDateParams", () => {
  it("covers the whole of a single day", () => {
    const day = new Date(2026, 11, 20);
    const { start_date, end_date } = clipDateParams({ from: day, to: day });
    expect(new Date(start_date!)).toEqual(new Date(2026, 11, 20, 0, 0, 0, 0));
    expect(new Date(end_date!)).toEqual(new Date(2026, 11, 20, 23, 59, 59, 999));
  });

  it("clears both dates without a range", () => {
    expect(clipDateParams(undefined)).toEqual({ start_date: null, end_date: null });
  });
});
