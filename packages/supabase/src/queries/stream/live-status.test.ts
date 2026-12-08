import { describe, expect, test } from "bun:test";
import { getLiveBroadcasters } from "./live-status";

/** Fake PostgREST: `total` live rows, served by .range like the real row cap. */
function fakeClient(total: number) {
  const ranges: [number, number][] = [];
  const all = Array.from({ length: total }, (_, i) => ({ broadcaster_id: `b${i}`, stream_id: `s${i}` }));
  const query = {
    select: () => query,
    eq: () => query,
    not: () => query,
    order: () => query,
    range: async (from: number, to: number) => {
      ranges.push([from, to]);
      return { data: all.slice(from, to + 1), error: null };
    },
  };
  return { client: { from: () => query } as never, ranges };
}

describe("getLiveBroadcasters", () => {
  test("pages past the row cap until a short page", async () => {
    const { client, ranges } = fakeClient(5);
    const rows = await getLiveBroadcasters(client, 2);
    expect(rows.map((r) => r.broadcaster_id)).toEqual(["b0", "b1", "b2", "b3", "b4"]);
    expect(ranges).toEqual([[0, 1], [2, 3], [4, 5]]);
  });

  test("an exact multiple ends on an empty page", async () => {
    const { client, ranges } = fakeClient(4);
    expect(await getLiveBroadcasters(client, 2)).toHaveLength(4);
    expect(ranges).toHaveLength(3);
  });
});
