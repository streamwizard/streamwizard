import { expect, test } from "bun:test";
import { POSTGREST_MAX_ROWS } from "../../lib/fetch-all-pages";
import { listPublishedCmsContent } from "./published";

/** cms_content_published with `total` rows, answering like PostgREST: never more than max_rows at once. */
function fakeClient(total: number) {
  const rows = Array.from({ length: total }, (_, i) => ({ content_id: String(i) }));
  const orders: string[] = [];
  let window = rows;
  const builder: Record<string, unknown> = {
    order: (column: string) => {
      orders.push(column);
      return builder;
    },
    limit: (count: number) => {
      window = rows.slice(0, count);
      return builder;
    },
    range: (from: number, to: number) => {
      window = rows.slice(from, to + 1);
      return builder;
    },
    then: (resolve: (value: unknown) => unknown) =>
      resolve({ data: window.slice(0, POSTGREST_MAX_ROWS), error: null }),
  };
  for (const name of ["from", "select", "eq"]) builder[name] = () => builder;
  return { client: builder as never, orders };
}

test("the index list has every published post, past PostgREST's row cap too", async () => {
  for (const total of [61, POSTGREST_MAX_ROWS + 5]) {
    const rows = await listPublishedCmsContent(fakeClient(total).client, "blog");
    expect(new Set(rows.map((row) => row.content_id)).size).toBe(total);
  }
});

test("the index list ends its order on the id, so posts can't move between reads", async () => {
  const { client, orders } = fakeClient(1);
  await listPublishedCmsContent(client, "blog");
  expect(orders).toEqual(["pinned_rank", "first_published_at", "content_id"]);
});
