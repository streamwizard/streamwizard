import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";
import type { ChatAssets } from "./types";
import { createChatAssetFetcher, loadChatAssets } from "./use-chat-assets";

/** What each resource answers; a number is an error status. */
let answers: Record<string, unknown>;
let requests: string[];
let published: ChatAssets[];
let cancel: () => void;

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const emotes = (code: string, url: string) => ({ emotes: { [code]: { name: code, url_2x: url, url_4x: url } } });

beforeEach(() => {
  jest.useFakeTimers();
  spyOn(console, "warn").mockImplementation(() => {});
  spyOn(console, "debug").mockImplementation(() => {});
  requests = [];
  published = [];
  answers = {
    "/a/badges": { badges: { mod: {} } },
    "/a/cheermotes": { cheermotes: { cheer: { prefix: "Cheer", tiers: [] } } },
    "/a/emotes?provider=7tv": emotes("catJAM", "7tv"),
    "/a/emotes?provider=ffz": emotes("catJAM", "ffz"),
  };
  spyOn(globalThis, "fetch").mockImplementation((async (url: string) => {
    requests.push(url);
    const answer = answers[url];
    return typeof answer === "number" ? new Response("{}", { status: answer }) : Response.json(answer);
  }) as never);
});
afterEach(() => {
  cancel();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const start = async () => {
  cancel = loadChatAssets(createChatAssetFetcher("/a"), ["7tv", "ffz"], (assets) => published.push(assets));
  await settle();
};

describe("loadChatAssets", () => {
  test("publishes once when everything loads, the later provider winning a shared code", async () => {
    await start();
    expect(published).toHaveLength(1);
    expect(Object.keys(published[0]!.badges)).toEqual(["mod"]);
    expect(published[0]!.thirdPartyEmotes.catJAM?.url_2x).toBe("ffz");
  });

  test("a map that fails is loaded later, on its own, while chat uses the rest", async () => {
    answers["/a/badges"] = 502;
    await start();
    expect(published).toHaveLength(1);
    expect(published[0]!.badges).toEqual({});
    expect(Object.keys(published[0]!.cheermotes)).toEqual(["cheer"]);

    answers["/a/badges"] = { badges: { mod: {} } };
    jest.advanceTimersByTime(2_000);
    await settle();
    expect(published).toHaveLength(2);
    expect(Object.keys(published[1]!.badges)).toEqual(["mod"]);
    expect(published[1]!.thirdPartyEmotes.catJAM?.url_2x).toBe("ffz");
    expect(requests.filter((url) => url === "/a/cheermotes")).toHaveLength(1);
    expect(requests.filter((url) => url === "/a/badges")).toHaveLength(2);
  });
});
