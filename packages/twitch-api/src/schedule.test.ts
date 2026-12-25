import { describe, expect, test } from "bun:test";
import type { AxiosInstance } from "axios";
import { TwitchModerationClient } from "./moderation";
import { TwitchScheduleClient } from "./schedule";

/* Finding one item in a list Twitch gives in pages. */

type Page = { params: Record<string, unknown> };

/** Answers page `after` (none: 0) and names the next one until `pages` are out. */
function helix(pages: unknown[], toData: (page: unknown) => unknown, asked: Page["params"][] = []): AxiosInstance {
  const get = async (_url: string, { params }: Page) => {
    asked.push(params);
    const at = Number(params.after ?? 0);
    return { data: { data: toData(pages[at]), pagination: at + 1 < pages.length ? { cursor: String(at + 1) } : {} } };
  };
  return { get } as unknown as AxiosInstance;
}

class Schedule extends TwitchScheduleClient {
  constructor(private readonly api: AxiosInstance) {
    super("12345");
  }
  protected override clientApi(): AxiosInstance {
    return this.api;
  }
}

/** The schedule as anyone can read it: only the app token gives an answer. */
class PublicSchedule extends TwitchScheduleClient {
  constructor(private readonly api: AxiosInstance) {
    super("12345");
  }
  protected override appApi(): AxiosInstance {
    return this.api;
  }
  protected override clientApi(): AxiosInstance {
    throw new Error("The streamer's token isn't needed for this");
  }
}

class Moderation extends TwitchModerationClient {
  constructor(private readonly api: AxiosInstance) {
    super("12345");
  }
  protected override clientApi(): AxiosInstance {
    return this.api;
  }
}

const week = (n: number) => [{ id: `s${n}`, title: `Week ${n}` }];

const failing = (status: number) => ({ get: async () => Promise.reject(Object.assign(new Error(String(status)), { response: { status } })) }) as unknown as AxiosInstance;

describe("findSegment", () => {
  test("looks past the first page, from the given time on", async () => {
    const asked: Page["params"][] = [];
    const schedule = new Schedule(helix([week(0), week(1), week(2)], (segments) => ({ segments }), asked));
    expect(await schedule.findSegment((s) => s.title === "Week 1", "2026-12-23T12:00:00Z")).toMatchObject({ id: "s1" });
    expect(asked.map((p) => [p.start_time, p.after])).toEqual([
      ["2026-12-23T12:00:00Z", undefined],
      ["2026-12-23T12:00:00Z", "1"],
    ]);
  });

  test("a weekly stream repeats without end: it stops looking", async () => {
    const asked: Page["params"][] = [];
    const schedule = new Schedule(helix(Array.from({ length: 100 }, (_, n) => week(n)), (segments) => ({ segments }), asked));
    expect(await schedule.findSegment(() => false)).toBeNull();
    expect(asked).toHaveLength(8);
  });

  test("no schedule is nothing found; any other failure throws", async () => {
    expect(await new Schedule(failing(404)).findSegment(() => true)).toBeNull();
    await expect(new Schedule(failing(503)).findSegment(() => true)).rejects.toThrow("503");
  });
});

describe("getUpcoming", () => {
  const segment = (id: string, day: number) => ({ id, start_time: `2027-01-${String(day).padStart(2, "0")}T19:00:00Z`, canceled_until: null });
  const until = new Date("2027-01-15T00:00:00Z");

  test("reads on until a stream starts too late, and leaves that one out", async () => {
    const asked: Page["params"][] = [];
    const pages = [[segment("a", 1), segment("b", 8)], [segment("c", 14), segment("d", 15)], [segment("e", 22)]];
    const upcoming = await new PublicSchedule(helix(pages, (segments) => ({ segments, vacation: null }), asked)).getUpcoming(until);
    expect(upcoming.segments.map(({ id }) => id)).toEqual(["a", "b", "c"]);
    expect(upcoming.vacation).toBeNull();
    expect(asked).toEqual([
      { broadcaster_id: "12345", first: 25 },
      { broadcaster_id: "12345", first: 25, after: "1" },
    ]);
  });

  test("stops at the last page, and gives the vacation", async () => {
    const vacation = { start_time: "2027-01-03T00:00:00Z", end_time: "2027-01-05T00:00:00Z" };
    const api = helix([[segment("a", 1)]], (segments) => ({ segments, vacation }));
    expect(await new PublicSchedule(api).getUpcoming(until)).toMatchObject({ segments: [{ id: "a" }], vacation });
  });

  test("no schedule is an empty one; not knowing isn't", async () => {
    expect(await new PublicSchedule(failing(404)).getUpcoming(until)).toEqual({ segments: [], vacation: null });
    await expect(new PublicSchedule(failing(503)).getUpcoming(until)).rejects.toThrow("503");
    await expect(new PublicSchedule(helix([null], () => undefined)).getUpcoming(until)).rejects.toThrow("no schedule");
  });
});

test("findBlockedTerm reads the whole list, capitals aside", async () => {
  const pages = Array.from({ length: 12 }, (_, n) => [{ id: `t${n}`, text: `Word ${n}` }]);
  const moderation = new Moderation(helix(pages, (terms) => terms));
  expect(await moderation.findBlockedTerm("word 11")).toMatchObject({ id: "t11" });
  expect(await moderation.findBlockedTerm("nope")).toBeNull();
});
