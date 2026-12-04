import { describe, expect, mock, test } from "bun:test";

const emote = (name: string, provider: string) => ({ id: provider, name, provider, url_1x: "", url_2x: "", url_4x: "" });
const cached = new Map<string, unknown>();
const resolved: string[] = [];

mock.module("@repo/twitch-api", () => ({ TwitchApi: class {} }));
mock.module("./cache", () => ({
  ASSET_TTL: { thirdPartyEmotes: 60_000 },
  getCached: async (key: string) => {
    resolved.push(key);
    return {};
  },
  setCached: async () => {},
  peekCached: async (key: string) => cached.get(key),
  peekMemory: (key: string) => cached.get(key),
  singleFlight: <T>(_key: string, fn: () => Promise<T>) => fn(),
}));

const { peekThirdPartyEmotesCached, warmThirdPartyEmotes } = await import("./third-party-emotes");

describe("peekThirdPartyEmotesCached", () => {
  test("undefined when no provider is cached", async () => {
    cached.clear();
    expect(await peekThirdPartyEmotesCached("b1")).toBeUndefined();
  });

  test("merges cached providers; later wins a name collision (ffz > bttv > 7tv)", async () => {
    cached.clear();
    cached.set("tpemotes:7tv:b1", { A: emote("A", "7tv"), B: emote("B", "7tv"), C: emote("C", "7tv") });
    cached.set("tpemotes:bttv:b1", { B: emote("B", "bttv"), C: emote("C", "bttv") });
    cached.set("tpemotes:ffz:b1", { C: emote("C", "ffz") });
    const map = await peekThirdPartyEmotesCached("b1");
    expect(map?.A?.provider).toBe("7tv");
    expect(map?.B?.provider).toBe("bttv");
    expect(map?.C?.provider).toBe("ffz");
  });

  test("one cached provider is enough", async () => {
    cached.clear();
    cached.set("tpemotes:bttv:b1", { B: emote("B", "bttv") });
    expect(Object.keys((await peekThirdPartyEmotesCached("b1")) ?? {})).toEqual(["B"]);
  });
});

describe("warmThirdPartyEmotes", () => {
  test("one provider cached: peek uses it, warm fills only the other two", async () => {
    cached.clear();
    resolved.length = 0;
    cached.set("tpemotes:7tv:b1", { A: emote("A", "7tv") });
    expect((await peekThirdPartyEmotesCached("b1"))?.A?.provider).toBe("7tv");
    warmThirdPartyEmotes("b1");
    expect(resolved.sort()).toEqual(["tpemotes:bttv:b1", "tpemotes:ffz:b1"]);
  });
});
