import { expect, test } from "bun:test";
import { addressHint } from "./address-hint";

test("a page's address, and that a saved one keeps working when it changes", () => {
  expect(addressHint("authors", "sam", "sam")).toBe("streamwizard.org/authors/sam");
  expect(addressHint("authors", "samira", "sam")).toBe("streamwizard.org/authors/samira. The old address will redirect here.");
  expect(addressHint("categories", "obs-setup", null)).toBe("streamwizard.org/categories/obs-setup");
  expect(addressHint("categories", "", "obs")).toBe("streamwizard.org/categories/…");
});
