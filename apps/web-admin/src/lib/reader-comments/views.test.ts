import { describe, expect, test } from "bun:test";
import { READER_COMMENT_VIEWS, readerCommentsHref, readerCommentsPlace } from "./views";

describe("the place a URL names", () => {
  test("a link leads back to its own list and page", () => {
    for (const view of READER_COMMENT_VIEWS) {
      for (const page of [1, 3]) {
        const query = new URL(readerCommentsHref(view, page), "https://admin.example").searchParams;
        expect(readerCommentsPlace(Object.fromEntries(query))).toEqual({ view, page });
      }
    }
  });

  test("anything else is the first page of what waits", () => {
    for (const params of [{}, { view: "all" }, { view: ["hidden", "waiting"] }, { page: "0" }, { page: "-1" }, { page: "1e9" }, { page: ["2"] }]) {
      expect(readerCommentsPlace(params)).toEqual({ view: "waiting", page: 1 });
    }
  });
});
