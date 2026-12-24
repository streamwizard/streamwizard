import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { StreamKeyField } from "./stream-key-field";

const KEY = "abcd1234".repeat(8);

test("a key that was just made is masked, can be copied, and says it won't come back", () => {
  const html = renderToStaticMarkup(<StreamKeyField id="key" streamKey={KEY} prefix="abcd1234" />);
  expect(html).toMatch(new RegExp(`<input[^>]*type="password"[^>]*`));
  expect(html).toContain(`value="${KEY}"`);
  expect(html).toContain('aria-label="Copy stream key"');
  expect(html).toContain("the one time you can see it");
});
