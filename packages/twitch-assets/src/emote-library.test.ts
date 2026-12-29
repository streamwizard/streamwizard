import { afterAll, beforeEach, describe, expect, mock, setSystemTime, test } from "bun:test";

/** Cache keys written to the shared cache table. */
const stored = new Set<string>();
let channelEmotes: () => Promise<{ id: string; name: string }[]>;

mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    chat = { getChannelEmotes: () => channelEmotes(), getGlobalEmotes: async () => [{ id: "25", name: "Kappa" }] };
  },
}));
mock.module("@repo/supabase/queries/assets/cache", () => ({
  selectCachedAsset: async () => ({ data: null, error: null }),
  upsertCachedAsset: async (_client: unknown, entry: { cacheKey: string }) => {
    stored.add(entry.cacheKey);
    return { error: null };
  },
}));

let respond: (url: string) => Response;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string) => respond(url)) as unknown as typeof fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
  setSystemTime();
});

const { resolveEmoteLibrary, searchEmotes } = await import("./emote-library");

const notFound = () => new Response("", { status: 404 });
const sectionIds = async (broadcasterId: string) => (await resolveEmoteLibrary(broadcasterId)).map((s) => s.id);

beforeEach(() => {
  setSystemTime();
  stored.clear();
  channelEmotes = async () => [{ id: "1", name: "mineHi" }];
  respond = notFound;
});

describe("resolveEmoteLibrary", () => {
  test("a channel without accounts at the providers is stored as it is", async () => {
    expect(await sectionIds("lib-1")).toEqual(["twitch:channel", "twitch:global"]);
    expect(stored.has("emotelibrary:lib-1")).toBe(true);
  });

  test("a provider that fails leaves its sections out for seconds only", async () => {
    respond = (url) => (url.includes("betterttv") ? new Response("", { status: 500 }) : notFound());
    expect(await sectionIds("lib-2")).toEqual(["twitch:channel", "twitch:global"]);
    expect(stored.has("emotelibrary:lib-2")).toBe(false);

    respond = (url) =>
      url.endsWith("/twitch/lib-2") && url.includes("betterttv")
        ? Response.json({ channelEmotes: [{ id: "c", code: "ChannelE" }], sharedEmotes: [] })
        : notFound();
    setSystemTime(Date.now() + 31_000);
    expect(await sectionIds("lib-2")).toEqual(["twitch:channel", "bttv:channel", "twitch:global"]);
    expect(stored.has("emotelibrary:lib-2")).toBe(true);
  });

  test("one 7TV set that fails is asked again too", async () => {
    respond = (url) => {
      if (url.endsWith("/users/twitch/lib-3")) return Response.json({ user: { emote_sets: [{ id: "s1", name: "Extra" }] } });
      if (url.endsWith("/emote-sets/s1")) return new Response("", { status: 503 });
      return notFound();
    };
    await sectionIds("lib-3");
    expect(stored.has("emotelibrary:lib-3")).toBe(false);
  });

  test("the channel's own emotes failing to load is not stored either", async () => {
    channelEmotes = async () => {
      throw new Error("Helix 503");
    };
    expect(await sectionIds("lib-4")).toEqual(["twitch:global"]);
    expect(stored.has("emotelibrary:lib-4")).toBe(false);
  });
});

describe("searchEmotes", () => {
  test("a provider that doesn't answer isn't one that found nothing", async () => {
    respond = () => new Response("", { status: 503 });
    expect(await searchEmotes("7tv", "down")).toBeNull();
    expect(await searchEmotes("ffz", "down")).toBeNull();

    respond = (url) => Response.json(url.includes("7tv") ? { data: { emotes: { items: [] } } } : { emoticons: [] });
    expect(await searchEmotes("7tv", "nothing")).toEqual([]);
    expect(await searchEmotes("ffz", "nothing")).toEqual([]);
  });
});
