import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";

const emote = (name: string, provider: string) => ({ id: provider, name, provider, url_1x: "", url_2x: "", url_4x: "" });
/** Memory tier (peekMemory / peekCached). */
const cached = new Map<string, unknown>();
/** Supabase tier (getCached). */
const db = new Map<string, unknown>();
const cacheReads: string[] = [];

// Real collapsing, not a passthrough: the warm test is about how many reads a
// burst of chat messages causes.
const flights = new Map<string, Promise<unknown>>();
function singleFlight<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = flights.get(key);
  if (existing) return existing as Promise<T>;
  const p = fn().finally(() => flights.delete(key));
  flights.set(key, p);
  return p;
}

mock.module("@repo/twitch-api", () => ({ TwitchApi: class {} }));
mock.module("./cache", () => ({
  ASSET_TTL: { thirdPartyEmotes: 60_000 },
  getCached: async (key: string) => {
    cacheReads.push(key);
    return db.get(key);
  },
  setCached: async () => {},
  peekCached: async (key: string) => cached.get(key),
  peekMemory: (key: string) => cached.get(key),
  singleFlight,
}));

let fetchCalls = 0;
const pendingFetches: Array<() => void> = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async () => {
  fetchCalls++;
  await new Promise<void>((r) => pendingFetches.push(r));
  return new Response("[]");
}) as unknown as typeof fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
});

const { peekThirdPartyEmotesCached, warmThirdPartyEmotes } = await import("./third-party-emotes");

const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  cached.clear();
  db.clear();
  cacheReads.length = 0;
  fetchCalls = 0;
});

describe("peekThirdPartyEmotesCached", () => {
  test("undefined when no provider is cached", async () => {
    expect(await peekThirdPartyEmotesCached("b1")).toBeUndefined();
  });

  test("returns cached maps highest precedence first (ffz, bttv, 7tv)", async () => {
    cached.set("tpemotes:7tv:b1", { A: emote("A", "7tv") });
    cached.set("tpemotes:bttv:b1", { B: emote("B", "bttv") });
    cached.set("tpemotes:ffz:b1", { C: emote("C", "ffz") });
    const maps = await peekThirdPartyEmotesCached("b1");
    expect(maps?.map((m) => Object.values(m)[0]!.provider)).toEqual(["ffz", "bttv", "7tv"]);
  });

  test("one cached provider is enough", async () => {
    cached.set("tpemotes:bttv:b1", { B: emote("B", "bttv") });
    expect(await peekThirdPartyEmotesCached("b1")).toEqual([{ B: emote("B", "bttv") }]);
  });
});

describe("warmThirdPartyEmotes", () => {
  test("one provider cached: peek uses it, warm fills only the other two", async () => {
    cached.set("tpemotes:7tv:b1", { A: emote("A", "7tv") });
    db.set("tpemotes:bttv:b1", {});
    db.set("tpemotes:ffz:b1", {});
    expect((await peekThirdPartyEmotesCached("b1"))?.[0]?.A?.provider).toBe("7tv");
    warmThirdPartyEmotes("b1");
    await tick();
    expect(cacheReads.sort()).toEqual(["tpemotes:bttv:b1", "tpemotes:ffz:b1"]);
    expect(fetchCalls).toBe(0);
  });

  test("N warms during one pending fetch cost 1 cache read and 1 fetch", async () => {
    cached.set("tpemotes:bttv:b2", {});
    cached.set("tpemotes:ffz:b2", {});
    for (let i = 0; i < 10; i++) {
      warmThirdPartyEmotes("b2");
      await tick();
    }
    expect(cacheReads).toEqual(["tpemotes:7tv:b2"]);
    // One 7TV fetch = its global set + the channel's set.
    expect(fetchCalls).toBe(2);

    for (const release of pendingFetches.splice(0)) release();
    await tick();
    expect(flights.size).toBe(0);
  });
});
