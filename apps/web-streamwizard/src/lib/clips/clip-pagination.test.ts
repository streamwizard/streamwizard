import { describe, expect, it } from "bun:test";
import buildClipQuery from "./build-clip-query";
import { firstClipPageHref, isPastLastClipPage, parseClipPage } from "./clip-pagination";

describe("parseClipPage", () => {
  it.each([
    [undefined, 1],
    ["3", 3],
    ["0", 1],
    ["-2", 1],
    ["abc", 1],
  ])("reads %p as page %p", (value, page) => {
    expect(parseClipPage(value)).toBe(page);
  });
});

describe("a page past the last one", () => {
  it("is told apart from other errors", () => {
    expect(isPastLastClipPage({ code: "PGRST103" })).toBe(true);
    expect(isPastLastClipPage({ code: "42501" })).toBe(false);
  });

  it("leads to the first page with the same filters", () => {
    expect(firstClipPageHref("/dashboard/clips", { page: "9", game_id: "123", search_query: undefined })).toBe(
      "/dashboard/clips?game_id=123",
    );
    expect(firstClipPageHref("/dashboard/clips", { page: "9" })).toBe("/dashboard/clips");
  });
});

describe("buildClipQuery", () => {
  it("asks for the first rows when the page isn't a number above zero", () => {
    const ranges: number[][] = [];
    const query = {
      order: () => query,
      range: (from: number, to: number) => {
        ranges.push([from, to]);
        return query;
      },
    };
    buildClipQuery({ page: "0" }, query);
    buildClipQuery({ page: "abc", per_page: "50" }, query);
    buildClipQuery({ page: "2" }, query);
    expect(ranges).toEqual([[0, 24], [0, 49], [25, 49]]);
  });
});
