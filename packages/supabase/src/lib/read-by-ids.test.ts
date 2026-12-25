import { expect, it } from "bun:test";
import { readByIds } from "./read-by-ids";

it("asks for each id once, in requests that fit a URL, and joins the answers", async () => {
  const requests: string[][] = [];
  const ids = Array.from({ length: 250 }, (_, i) => `id-${i}`);
  const rows = await readByIds([...ids, "id-0"], async (some) => {
    requests.push(some);
    return { data: some, error: null };
  });
  expect(rows).toEqual(ids);
  expect(requests.map((request) => request.length)).toEqual([100, 100, 50]);
});

it("asks nothing without ids", async () => {
  expect(await readByIds([], () => Promise.reject(new Error("asked")))).toEqual([]);
});

it("throws when a later request fails, instead of answering with part of the rows", async () => {
  const read = async (ids: string[]) => (ids.includes("b") ? { data: null, error: new Error("timeout") } : { data: ids, error: null });
  await expect(readByIds(["a", "b"], read, 1)).rejects.toThrow("timeout");
});
