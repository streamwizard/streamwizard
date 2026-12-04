import { beforeEach, describe, expect, mock, test } from "bun:test";

const emote = (name: string, provider: "7tv" | "bttv" | "ffz" = "7tv") => ({
  id: `${provider}-${name}`,
  name,
  provider,
  url_1x: `https://x/${name}/1`,
  url_2x: `https://x/${name}/2`,
  url_4x: `https://x/${name}/4`,
});

let emoteMap: Record<string, ReturnType<typeof emote>> | undefined;
let emoteMaps: Array<Record<string, ReturnType<typeof emote>>> | undefined;
const warmed: string[] = [];

mock.module("@repo/twitch-assets", () => ({
  peekBadgesCached: async () => ({ moderator: { "1": { url_1x: "b1", url_2x: "b2", url_4x: "b4" } } }),
  peekUserCached: async () => ({ profile_image_url: "https://x/avatar.png" }),
  peekThirdPartyEmotesCached: async () => emoteMaps ?? (emoteMap && [emoteMap]),
  warmBadges: () => {},
  warmUser: () => {},
  warmThirdPartyEmotes: (id: string) => warmed.push(id),
}));

const { enrichOverlayEvent } = await import("./enrichOverlayEvent");

function chat(fragments: Array<{ type: string; text: string }>) {
  return {
    chatter_user_id: "42",
    message: { text: fragments.map((f) => f.text).join(""), fragments },
    badges: [{ set_id: "moderator", id: "1", info: "" }],
  };
}

beforeEach(() => {
  emoteMap = { KEKW: emote("KEKW"), catJAM: emote("catJAM", "bttv"), constructor: emote("constructor") };
  emoteMaps = undefined;
  warmed.length = 0;
});

describe("enrichOverlayEvent third_party_emotes", () => {
  test("adds only the emotes used as words in text fragments", async () => {
    const out = (await enrichOverlayEvent("b1", "channel.chat.message", chat([
      { type: "text", text: "hi KEKW  catJAM\tkekw" },
    ]))) as Record<string, unknown>;
    expect(out.third_party_emotes).toEqual({ KEKW: emote("KEKW"), catJAM: emote("catJAM", "bttv") });
  });

  test("a hit still asks warm to fill providers that are missing", async () => {
    emoteMap = { KEKW: emote("KEKW") }; // only 7TV cached
    const out = (await enrichOverlayEvent("b1", "channel.chat.message", chat([
      { type: "text", text: "KEKW" },
    ]))) as Record<string, unknown>;
    expect(out.third_party_emotes).toEqual({ KEKW: emote("KEKW") });
    expect(warmed).toEqual(["b1"]);
  });

  test("the first map that has a name wins (maps come highest precedence first)", async () => {
    emoteMaps = [{ KEKW: emote("KEKW", "ffz") }, { KEKW: emote("KEKW", "bttv"), catJAM: emote("catJAM", "bttv") }];
    const out = (await enrichOverlayEvent("b1", "channel.chat.message", chat([
      { type: "text", text: "KEKW catJAM constructor toString" },
    ]))) as Record<string, unknown>;
    expect(out.third_party_emotes).toEqual({ KEKW: emote("KEKW", "ffz"), catJAM: emote("catJAM", "bttv") });
  });

  test("a word only in an emote fragment is ignored", async () => {
    const out = (await enrichOverlayEvent("b1", "channel.chat.message", chat([
      { type: "text", text: "look " },
      { type: "emote", text: "KEKW" },
    ]))) as Record<string, unknown>;
    expect("third_party_emotes" in out).toBe(false);
  });

  test("a word with punctuation attached does not match", async () => {
    const out = (await enrichOverlayEvent("b1", "channel.chat.message", chat([
      { type: "text", text: "KEKW! (catJAM)" },
    ]))) as Record<string, unknown>;
    expect("third_party_emotes" in out).toBe(false);
  });

  test("on a cache miss the field is absent and a warm is started", async () => {
    emoteMap = undefined;
    const out = (await enrichOverlayEvent("b1", "channel.chat.message", chat([
      { type: "text", text: "KEKW" },
    ]))) as Record<string, unknown>;
    expect("third_party_emotes" in out).toBe(false);
    expect(warmed).toEqual(["b1"]);
  });

  test("existing fields are untouched and the input is not mutated", async () => {
    const input = chat([{ type: "text", text: "KEKW" }]);
    const before = structuredClone(input);
    const out = (await enrichOverlayEvent("b1", "channel.chat.message", input)) as Record<string, unknown>;
    expect(input).toEqual(before);
    expect(out.message).toBe(input.message);
    expect(out.chatter_user_id).toBe("42");
    expect(out.user_profile_image_url).toBe("https://x/avatar.png");
    expect((out.badges as Array<Record<string, unknown>>)[0]).toMatchObject({ set_id: "moderator", id: "1", url_2x: "b2" });
  });

  test("a non-chat event never gets the field nor a warm", async () => {
    emoteMap = undefined;
    const out = (await enrichOverlayEvent("b1", "channel.subscription.message", {
      user_id: "42",
      message: { text: "KEKW", emotes: [] },
    })) as Record<string, unknown>;
    expect("third_party_emotes" in out).toBe(false);
    expect(warmed).toEqual([]);
  });
});
