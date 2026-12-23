import { afterAll, beforeEach, describe, expect, mock, setSystemTime, test } from "bun:test";

const HOUR = 60 * 60_000;

const emote = (name: string, provider: string) => ({ id: provider, name, provider, url_1x: "", url_2x: "", url_4x: "" });

/** The shared cache table (Supabase tier). The memory tier is the real one, so every test uses its own broadcaster. */
const table = new Map<string, { payload: unknown; expiresAt: number }>();
const cacheReads: string[] = [];

mock.module("@repo/twitch-api", () => ({ TwitchApi: class {} }));
mock.module("@repo/supabase/queries/assets/cache", () => ({
  selectCachedAsset: async (_client: unknown, key: string, expiredForMs = 0) => {
    cacheReads.push(key);
    const row = table.get(key);
    if (!row || row.expiresAt <= Date.now() - expiredForMs) return { data: null, error: null };
    return { data: { payload: row.payload, expires_at: new Date(row.expiresAt).toISOString() }, error: null };
  },
  upsertCachedAsset: async (_client: unknown, entry: { cacheKey: string; payload: unknown; expiresAt: number }) => {
    table.set(entry.cacheKey, { payload: entry.payload, expiresAt: entry.expiresAt });
    return { error: null };
  },
}));

let fetchCalls = 0;
let respond: (url: string) => Response | Promise<Response>;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string) => {
  fetchCalls++;
  return respond(url);
}) as unknown as typeof fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
  setSystemTime();
});

const { setCached } = await import("./cache");
const { peekThirdPartyEmotesCached, resolveThirdPartyEmotes, warmThirdPartyEmotes } = await import("./third-party-emotes");

const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  setSystemTime();
  table.clear();
  cacheReads.length = 0;
  fetchCalls = 0;
  respond = () => new Response("[]");
});

describe("peekThirdPartyEmotesCached", () => {
  test("undefined when no provider is cached", async () => {
    expect(await peekThirdPartyEmotesCached("none")).toBeUndefined();
  });

  test("returns cached maps highest precedence first (ffz, bttv, 7tv)", async () => {
    await setCached("tpemotes:7tv:all", { A: emote("A", "7tv") }, HOUR);
    await setCached("tpemotes:bttv:all", { B: emote("B", "bttv") }, HOUR);
    await setCached("tpemotes:ffz:all", { C: emote("C", "ffz") }, HOUR);
    const maps = await peekThirdPartyEmotesCached("all");
    expect(maps?.map((m) => Object.values(m)[0]!.provider)).toEqual(["ffz", "bttv", "7tv"]);
  });

  test("one cached provider is enough", async () => {
    await setCached("tpemotes:bttv:one", { B: emote("B", "bttv") }, HOUR);
    expect(await peekThirdPartyEmotesCached("one")).toEqual([{ B: emote("B", "bttv") }]);
  });
});

describe("warmThirdPartyEmotes", () => {
  test("one provider cached: peek uses it, warm fills only the other two", async () => {
    await setCached("tpemotes:7tv:part", { A: emote("A", "7tv") }, HOUR);
    expect((await peekThirdPartyEmotesCached("part"))?.[0]?.A?.provider).toBe("7tv");

    table.set("tpemotes:bttv:part", { payload: {}, expiresAt: Date.now() + HOUR });
    table.set("tpemotes:ffz:part", { payload: {}, expiresAt: Date.now() + HOUR });
    cacheReads.length = 0;
    warmThirdPartyEmotes("part");
    await tick();
    expect(cacheReads.sort()).toEqual(["tpemotes:bttv:part", "tpemotes:ffz:part"]);
    expect(fetchCalls).toBe(0);
  });

  test("N warms during one pending fetch cost 1 cache read and 1 fetch", async () => {
    await setCached("tpemotes:bttv:burst", {}, HOUR);
    await setCached("tpemotes:ffz:burst", {}, HOUR);
    const pending: Array<() => void> = [];
    respond = async () => {
      await new Promise<void>((r) => pending.push(r));
      return new Response("[]");
    };
    for (let i = 0; i < 10; i++) {
      warmThirdPartyEmotes("burst");
      await tick();
    }
    expect(cacheReads).toEqual(["tpemotes:7tv:burst"]);
    // One 7TV fetch = its global set + the channel's set.
    expect(fetchCalls).toBe(2);

    for (const release of pending) release();
    await tick();
    expect(table.has("tpemotes:7tv:burst")).toBe(true);
  });
});

describe("resolveThirdPartyEmotes", () => {
  const bttvGlobal = [{ id: "g", code: "GlobalE" }];
  const bttvChannel = { channelEmotes: [{ id: "c", code: "ChannelE" }], sharedEmotes: [] };
  /** BTTV up for its globals, with the given answer for the channel. */
  const bttv = (channel: () => Response) => (url: string) =>
    url.endsWith("/emotes/global") ? Response.json(bttvGlobal) : channel();
  const names = async (broadcasterId: string) => Object.keys(await resolveThirdPartyEmotes("bttv", broadcasterId)).sort();

  const failures: [string, () => Response][] = [
    ["a 500", () => new Response("", { status: 500 })],
    ["a 429", () => new Response("", { status: 429 })],
    ["a body that isn't JSON", () => new Response("<html>")],
    [
      "a timeout",
      () => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      },
    ],
  ];
  for (const [i, [name, failure]] of failures.entries()) {
    test(`${name} costs the channel's emotes for seconds, not for the hour`, async () => {
      const id = `fail-${i}`;
      respond = bttv(failure);
      expect(await names(id)).toEqual(["GlobalE"]);
      // Other processes don't get the incomplete map from the shared table.
      expect(table.size).toBe(0);

      // A burst of requests meanwhile doesn't hammer the provider.
      fetchCalls = 0;
      respond = bttv(() => Response.json(bttvChannel));
      await names(id);
      expect(fetchCalls).toBe(0);

      setSystemTime(Date.now() + 31_000);
      expect(await names(id)).toEqual(["ChannelE", "GlobalE"]);
    });
  }

  test("a 404 means the channel has no account there, and is kept for the hour", async () => {
    respond = bttv(() => new Response("", { status: 404 }));
    expect(await names("no-account")).toEqual(["GlobalE"]);
    expect(table.has("tpemotes:bttv:no-account")).toBe(true);

    fetchCalls = 0;
    setSystemTime(Date.now() + HOUR - 60_000);
    await names("no-account");
    expect(fetchCalls).toBe(0);
  });

  test("a failed refresh keeps the map from before it expired", async () => {
    respond = bttv(() => Response.json(bttvChannel));
    await names("refresh");

    setSystemTime(Date.now() + HOUR + 1000);
    respond = () => new Response("", { status: 503 });
    expect(await names("refresh")).toEqual(["ChannelE", "GlobalE"]);
  });

  test("a map that expired more than a day ago is not brought back", async () => {
    table.set("tpemotes:bttv:old", { payload: { Old: emote("Old", "bttv") }, expiresAt: Date.now() - 25 * HOUR });
    respond = bttv(() => new Response("", { status: 503 }));
    expect(await names("old")).toEqual(["GlobalE"]);
  });
});
