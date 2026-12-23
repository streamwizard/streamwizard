import { expect, it } from "bun:test";
import { straightQuotes } from "./quotes";

it("makes curly quotes straight and leaves the rest", () => {
  expect(straightQuotes("“Don’t”, she said. ‘5\u203210’")).toBe("\"Don't\", she said. '5\u203210'");
});
