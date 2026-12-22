import { afterEach, expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { SearchPreview } from "./search-preview";

const title = "A title that runs on for much longer than a search result has room for, so its end gets cut";
const browserDocument = globalThis.document;

afterEach(() => {
  globalThis.document = browserDocument;
});

test("the first render is the same with and without a browser to measure in", () => {
  const preview = <SearchPreview title={title} description="" path="/blog/long" />;
  const fromServer = renderToString(preview);
  // Ten pixels a character: the title doesn't fit.
  const context = { measureText: (text: string) => ({ width: text.length * 10 }) };
  globalThis.document = { createElement: () => ({ getContext: () => context }) } as unknown as Document;
  expect(renderToString(preview)).toBe(fromServer);
  expect(fromServer).toContain(title);
});
