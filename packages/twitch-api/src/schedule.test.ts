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

class Moderation extends TwitchModerationClient {
  constructor(private readonly api: AxiosInstance) {
    super("12345");
  }
  protected override clientApi(): AxiosInstance {
    return this.api;
  }
}

const week = (n: number) => [{ id: `s${n}`, title: `Week ${n}` }];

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
    const failing = (status: number) => ({ get: async () => Promise.reject(Object.assign(new Error(String(status)), { response: { status } })) }) as unknown as AxiosInstance;
    expect(await new Schedule(failing(404)).findSegment(() => true)).toBeNull();
    await expect(new Schedule(failing(503)).findSegment(() => true)).rejects.toThrow("503");
  });
});

test("findBlockedTerm reads the whole list, capitals aside", async () => {
  const pages = Array.from({ length: 12 }, (_, n) => [{ id: `t${n}`, text: `Word ${n}` }]);
  const moderation = new Moderation(helix(pages, (terms) => terms));
  expect(await moderation.findBlockedTerm("word 11")).toMatchObject({ id: "t11" });
  expect(await moderation.findBlockedTerm("nope")).toBeNull();
});
