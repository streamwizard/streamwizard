import { beforeEach, describe, expect, it, mock } from "bun:test";

// A channel with two finished streams and one that is live now. The rows are
// what stream.online and the live stream watcher store.
type Row = Record<string, unknown>;
const CHANNEL = "channel-1";
const sample = (stream_id: string, offset_seconds: number, viewer_count: number, title: string, game_name: string): Row => ({
  stream_id, offset_seconds, viewer_count, title, game_name, game_id: null, id: `${stream_id}-${offset_seconds}`,
});

let tables: Record<string, Row[]>;

/** Answers the few PostgREST filters these reads use, from the rows above. */
function fakeQuery(table: string) {
  let rows = [...(tables[table] ?? [])];
  const query = {
    select: () => query,
    eq: (column: string, value: unknown) => ((rows = rows.filter((r) => r[column] === value)), query),
    neq: (column: string, value: unknown) => ((rows = rows.filter((r) => r[column] !== value)), query),
    in: (column: string, values: unknown[]) => ((rows = rows.filter((r) => values.includes(r[column]))), query),
    not: (column: string) => ((rows = rows.filter((r) => r[column] != null)), query),
    order: (column: string, { ascending }: { ascending: boolean }) => {
      if (column !== "id") rows.sort((a, b) => (a[column]! < b[column]! ? -1 : 1) * (ascending ? 1 : -1));
      return query;
    },
    limit: (n: number) => ((rows = rows.slice(0, n)), query),
    range: async (from: number, to: number) => ({ data: rows.slice(from, to + 1), error: null }),
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    then: (resolve: (result: { data: Row[]; error: null }) => unknown) => resolve({ data: rows, error: null }),
  };
  return query;
}

mock.module("server-only", () => ({}));
mock.module("@repo/supabase/next/server", () => ({ createClient: async () => ({ from: fakeQuery }) }));

const { getRecentStreamsData } = await import("./recent-streams");
const { getStatsRowData } = await import("./stream-stats");

beforeEach(() => {
  tables = {
    broadcaster_live_status: [{ broadcaster_id: CHANNEL, stream_id: "live", stream_started_at: "2026-12-20T18:00:00Z" }],
    vods: [
      { broadcaster_id: CHANNEL, stream_id: "first", started_at: "2026-12-01T18:00:00Z" },
      { broadcaster_id: CHANNEL, stream_id: "live", started_at: "2026-12-20T18:00:00Z" },
      { broadcaster_id: CHANNEL, stream_id: "second", started_at: "2026-12-10T18:00:00Z" },
      { broadcaster_id: "someone-else", stream_id: "other", started_at: "2026-12-15T18:00:00Z" },
    ],
    stream_viewer_counts: [
      sample("first", 60, 5, "Old title", "Chess"),
      sample("second", 60, 40, "Starting", "Just Chatting"),
      sample("second", 7200, 25, "Boss fight", "Elden Ring"),
      sample("live", 60, 10, "Now", "Chess"),
      sample("live", 1800, 30, "Now", "Chess"),
    ],
    stream_events: [],
  };
});

describe("recent streams", () => {
  it("lists the channel's earlier streams, newest first, without the current one", async () => {
    const streams = await getRecentStreamsData(CHANNEL, "live");
    expect(streams.map((s) => s.streamId)).toEqual(["second", "first"]);
  });

  it("shows how a stream ended: its last title and category, its length and its peak", async () => {
    const [second] = await getRecentStreamsData(CHANNEL, "live");
    expect(second).toEqual({
      streamId: "second",
      title: "Boss fight",
      categoryName: "Elden Ring",
      startedAt: "2026-12-10T18:00:00Z",
      durationSeconds: 7200,
      peakViewers: 40,
    });
  });

  it("keeps a stream without viewer samples, with an unknown length", async () => {
    tables.stream_viewer_counts = [];
    const [second] = await getRecentStreamsData(CHANNEL, "live");
    expect(second).toMatchObject({ streamId: "second", title: null, durationSeconds: null, peakViewers: 0 });
  });
});

describe("stats row", () => {
  it("compares with the stream before this one", async () => {
    const { previous } = await getStatsRowData("live", CHANNEL, "2026-12-20T18:00:00Z", null);
    expect(previous).toMatchObject({ peakViewers: 40, durationSeconds: 7200 });
  });

  it("counts time on air up to the last sample while the stream has no end time", async () => {
    const { current } = await getStatsRowData("live", CHANNEL, "2026-12-20T18:00:00Z", null);
    expect(current.durationSeconds).toBe(1800);
  });

  it("uses the end time once there is one", async () => {
    const { current } = await getStatsRowData("live", CHANNEL, "2026-12-20T18:00:00Z", "2026-12-20T19:00:00Z");
    expect(current.durationSeconds).toBe(3600);
  });

  it("ignores an end time left over from an earlier stream", async () => {
    const { current } = await getStatsRowData("live", CHANNEL, "2026-12-20T18:00:00Z", "2026-12-10T20:00:00Z");
    expect(current.durationSeconds).toBe(1800);
  });
});
