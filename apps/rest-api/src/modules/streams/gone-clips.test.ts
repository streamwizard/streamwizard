import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { TwitchApi } from "@repo/twitch-api";

// What matters most: a clip that is still on Twitch is never hidden, whatever
// Twitch answers.

mock.module("@repo/supabase", () => ({ supabase: {} }));
const reported: unknown[] = [];
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (error: unknown) => reported.push(error) }));
const queries = await import("@repo/supabase/queries/clips/gone-clips");
const { checkMissingClips, NEW_CLIP_MS } = await import("./gone-clips");

const KNOWN = "known-clip";
const STARTED_AT = new Date();

/** The clips Twitch has, and the ones of the account that the sync didn't get. */
let onTwitch: Set<string>;
let missing: string[];
let asked: string[][];
let hidden: string[];
let saved: string[];
let listings: unknown[];
/** What Twitch answers a lookup with, when it isn't the truth. */
let answer: ((ids: string[], call: number) => unknown) | null;

const there = (ids: string[]) => ids.filter((id) => onTwitch.has(id)).map((id) => ({ id }));
const twitch = {
  clips: {
    getClipsByIds: async (ids: string[]) => {
      asked.push(ids);
      return answer ? answer(ids, asked.length) : there(ids);
    },
    getClips: async (params: unknown) => {
      listings.push(params);
      return { data: there([KNOWN]) };
    },
  },
} as unknown as TwitchApi;

const check = (knownClipId: string | undefined = KNOWN, stopping = new AbortController().signal) =>
  checkMissingClips("user-1", twitch, {
    startedAt: STARTED_AT,
    knownClipId,
    save: async (clips) => void saved.push(...clips.map(({ id }) => id)),
    stopping,
  });
const many = (count: number, name = "clip") => Array.from({ length: count }, (_, i) => `${name}-${i}`);

const list = spyOn(queries, "listClipsToLookUp");
const hide = spyOn(queries, "hideGoneClips");
beforeAll(() => {
  list.mockImplementation(async (_client, _userId, { limit }) => missing.slice(0, limit));
  hide.mockImplementation(async (_client, _userId, ids) => void hidden.push(...ids));
});
afterAll(() => void mock.restore());

beforeEach(() => {
  onTwitch = new Set([KNOWN]);
  [missing, asked, hidden, saved, listings, answer] = [[], [], [], [], [], null];
  reported.length = 0;
});

describe("a clip the sync didn't get", () => {
  test("is hidden when Twitch leaves it out of two lookups, and saved when Twitch has it", async () => {
    missing = ["gone", "there"];
    onTwitch.add("there");
    await check();
    expect(asked).toEqual([["gone", "there", KNOWN], ["gone", KNOWN]]);
    expect(hidden).toEqual(["gone"]);
    expect(saved).toEqual(["there"]);
    expect(reported).toEqual([]);
  });

  test("isn't hidden on a channel with thousands of clips", async () => {
    missing = many(5000);
    for (const id of missing) onTwitch.add(id);
    await check();
    expect(hidden).toEqual([]);
    expect(saved).toHaveLength(990);
    expect(asked).toHaveLength(10);
    expect(Math.max(...asked.map((ids) => ids.length))).toBe(100);
  });

  test("is left alone while it is too new for Twitch to list it", async () => {
    await check();
    const { before, madeBefore } = list.mock.lastCall![2];
    expect(before).toEqual(STARTED_AT);
    expect(Date.now() - madeBefore.getTime()).toBeGreaterThanOrEqual(NEW_CLIP_MS);
  });

  test("costs no call to Twitch when there is none", async () => {
    await check();
    expect([asked, listings]).toEqual([[], []]);
  });
});

describe("nothing is hidden", () => {
  const wrong: [string, (ids: string[], call: number) => unknown][] = [
    ["an error, a timeout, a rate limit or a refused login", () => Promise.reject(new Error("no answer"))],
    ["no clips at all", () => []],
    ["clips without the one that is certainly there", (ids) => there(ids).filter(({ id }) => id !== KNOWN)],
    ["something that isn't a list", () => ({ id: KNOWN })],
    ["a clip without an id", () => [{ id: KNOWN }, {}]],
    ["a clip nobody asked for", () => [{ id: KNOWN }, { id: "other" }]],
    ["an error the second time", (ids, call) => (call % 2 ? there(ids) : Promise.reject(new Error("no answer")))],
  ];
  test.each(wrong)("when Twitch gives %s", async (_name, wrongAnswer) => {
    missing = ["gone", "there"];
    onTwitch.add("there");
    answer = wrongAnswer;
    await check();
    expect(hidden).toEqual([]);
    expect(reported).toHaveLength(1);
  });

  test("when Twitch gives only part of an answer", async () => {
    missing = many(60);
    for (const id of missing) onTwitch.add(id);
    // The known clip is always in it, and only 20 clips at a time.
    answer = (ids) => there(ids).slice(-20);
    await check();
    expect(hidden).toEqual([]);
    expect(saved).toHaveLength(38);
  });

  test("when our own list can't be read", async () => {
    list.mockImplementationOnce(async () => Promise.reject(new Error("database down")));
    await check();
    expect([hidden, asked]).toEqual([[], []]);
    expect(reported).toHaveLength(1);
  });
});

describe("one run", () => {
  test("goes on after one odd answer, and stops when Twitch has a problem", async () => {
    missing = many(990);
    answer = (ids, call) => (call === 1 ? [] : there(ids));
    await check();
    expect(hidden).toEqual(missing.slice(99));

    [asked, hidden] = [[], []];
    answer = () => [];
    await check();
    expect(asked).toHaveLength(2);
    expect(hidden).toEqual([]);
  });

  test("ends between two lookups when the server stops", async () => {
    missing = many(300);
    const stopping = new AbortController();
    answer = (ids, call) => {
      if (call === 2) stopping.abort();
      return there(ids);
    };
    await check(KNOWN, stopping.signal);
    expect(hidden).toEqual(missing.slice(0, 99));
  });
});

describe("a channel whose own list came back empty", () => {
  const checkEmpty = () =>
    checkMissingClips("user-1", twitch, { startedAt: STARTED_AT, knownClipId: undefined, save: async () => {}, stopping: new AbortController().signal });

  test("is checked with a clip of another channel", async () => {
    missing = ["gone"];
    await checkEmpty();
    expect(listings).toHaveLength(1);
    expect(hidden).toEqual(["gone"]);
  });

  test("keeps its clips when Twitch shows us no clips of anyone", async () => {
    missing = ["gone"];
    onTwitch.clear();
    await checkEmpty();
    expect([hidden, asked]).toEqual([[], []]);
  });
});
