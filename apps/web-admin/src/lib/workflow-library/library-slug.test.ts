import { expect, test } from "bun:test";
import { librarySlug } from "@/lib/workflow-library/library-slug";

const ID = "1f0c9a7e-1111-4111-8111-111111111111";

test("a workflow's address is its name and a piece of its id", () => {
  expect(librarySlug("Thank a raider!", ID)).toBe("thank-a-raider-1f0c9a7e");
  // A name without a letter or digit we can use in an address.
  expect(librarySlug("🎉 ありがとう", ID)).toBe("workflow-1f0c9a7e");
  expect(librarySlug("x".repeat(100), ID)).toMatch(/^[a-z0-9-]{1,80}$/);
});
