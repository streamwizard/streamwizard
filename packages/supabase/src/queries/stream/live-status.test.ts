import { describe, expect, test } from "bun:test";
import { getLiveBroadcasters } from "./live-status";

/**
 * Fake PostgREST: `total` live rows sorted by broadcaster_id, honouring .gt
 * and .limit, with a server row cap (`maxRows`) like PostgREST's max_rows.
 */
function fakeClient(total: number, maxRows = Infinity) {
  const all = Array.from({ length: total }, (_, i) => ({ broadcaster_id: `b${String(i).padStart(3, "0")}`, stream_id: `s${i}` }));
  const requests: (string | null)[] = [];
  const from = () => {
    let after: string | null = null;
    const query = {
      select: () => query,
      eq: () => query,
      not: () => query,
      gt: (_col: string, value: string) => ((after = value), query),
      order: () => query,
      limit: async (n: number) => {
        requests.push(after);
        const rest = all.filter((r) => after === null || r.broadcaster_id > after);
        return { data: rest.slice(0, Math.min(n, maxRows)), error: null };
      },
    };
    return query;
  };
  return { client: { from } as never, requests };
}

describe("getLiveBroadcasters", () => {
  test("pages by broadcaster_id until an empty page", async () => {
    const { client, requests } = fakeClient(5);
    const rows = await getLiveBroadcasters(client, 2);
    expect(rows.map((r) => r.broadcaster_id)).toEqual(["b000", "b001", "b002", "b003", "b004"]);
    expect(requests).toEqual([null, "b001", "b003", "b004"]);
  });

  test("a server row cap below the page size doesn't truncate", async () => {
    const { client } = fakeClient(7, 3);
    expect(await getLiveBroadcasters(client, 1000)).toHaveLength(7);
  });
});
