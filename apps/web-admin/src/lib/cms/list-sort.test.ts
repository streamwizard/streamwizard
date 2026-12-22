import { expect, test } from "bun:test";
import { listSortOptions, readListSort } from "@/lib/cms/list-sort";

test("a search shows the best match first, unless another order is picked", () => {
  expect(readListSort(undefined, true)).toBe("relevance");
  expect(readListSort("updated", true)).toBe("updated");
  expect(readListSort("title", true)).toBe("title");
});

test("without a search there is no best match", () => {
  expect(readListSort(undefined, false)).toBe("updated");
  expect(readListSort("relevance", false)).toBe("updated");
  expect(readListSort("published", false)).toBe("published");
  expect(readListSort("bogus", false)).toBe("updated");
  expect(listSortOptions(false).map((option) => option.value)).not.toContain("relevance");
});
