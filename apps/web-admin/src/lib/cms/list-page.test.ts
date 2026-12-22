import { describe, expect, it } from "bun:test";
import { readListPage } from "./list-page";

const PAGE_SIZE = 25;

/** A list of `total` rows that answers a page like PostgREST: empty right at the end, 416 without a count past it. */
function fakeList(total: number) {
  const reads: number[] = [];
  const read = async (page: number) => {
    reads.push(page);
    const from = (page - 1) * PAGE_SIZE;
    if (from > total) return { data: null, count: null, status: 416, error: { message: "past the end" } };
    const rows = Array.from({ length: total }, (_, index) => index + 1);
    return { data: rows.slice(from, from + PAGE_SIZE), count: total, status: 200, error: null };
  };
  return { read, reads };
}

describe("readListPage", () => {
  it("reads a page that has rows once", async () => {
    const { read, reads } = fakeList(51);
    const list = await readListPage(3, PAGE_SIZE, read);
    expect(list).toMatchObject({ page: 3, data: [51], count: 51 });
    expect(reads).toEqual([3]);
  });

  it("shows the previous page after the last row on the last page is gone", async () => {
    const { read } = fakeList(50);
    const list = await readListPage(3, PAGE_SIZE, read);
    expect(list).toMatchObject({ page: 2, count: 50, error: null });
    expect(list.data).toHaveLength(25);
    expect(list.data?.at(-1)).toBe(50);
  });

  it("shows the last page that has rows for a page far past the end", async () => {
    const { read } = fakeList(60);
    const list = await readListPage(9, PAGE_SIZE, read);
    expect(list).toMatchObject({ page: 3, count: 60, error: null });
    expect(list.data).toHaveLength(10);
  });

  it("shows an empty first page when there is nothing at all", async () => {
    const { read } = fakeList(0);
    expect(await readListPage(2, PAGE_SIZE, read)).toMatchObject({ page: 1, data: [], count: 0, error: null });
    const first = fakeList(0);
    expect(await readListPage(1, PAGE_SIZE, first.read)).toMatchObject({ page: 1, data: [], count: 0 });
    expect(first.reads).toEqual([1]);
  });

  it("gives a query error back instead of trying other pages", async () => {
    const reads: number[] = [];
    const list = await readListPage(3, PAGE_SIZE, async (page) => {
      reads.push(page);
      return { data: null, count: null, status: 500, error: { message: "down" } };
    });
    expect(list).toMatchObject({ page: 3, error: { message: "down" } });
    expect(reads).toEqual([3]);
  });
});
