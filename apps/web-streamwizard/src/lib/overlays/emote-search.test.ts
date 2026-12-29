import { afterEach, expect, spyOn, test } from "bun:test";
import { searchEmotes, searchFailureText } from "./emote-search";

const emote = { code: "ratJAM", url: "https://cdn.7tv.app/emote/1/2x.webp" };
const answers: Record<string, () => Response | Promise<Response>> = {};
const fetched = spyOn(globalThis, "fetch").mockImplementation((async (url: string) =>
  answers[new URL(url, "https://streamwizard.test").searchParams.get("provider")!]!()) as never);

afterEach(() => fetched.mockClear());

test("a provider that found nothing isn't one that failed", async () => {
  answers["7tv"] = () => Response.json({ emotes: [emote] });
  answers.ffz = () => Response.json({ emotes: [] });
  expect(await searchEmotes("rat")).toEqual({
    sections: [{ id: "search:7tv", title: "Search · All of 7TV", emotes: [emote] }],
    failed: [],
  });
});

test("an error answer and a lost connection are named, and the other provider still shows", async () => {
  answers["7tv"] = () => Promise.reject(new TypeError("Failed to fetch"));
  answers.ffz = () => Response.json({ emotes: [emote] });
  expect(await searchEmotes("rat")).toMatchObject({ sections: [{ id: "search:ffz" }], failed: ["7TV"] });

  answers.ffz = () => Response.json({ error: "Upstream failure" }, { status: 502 });
  expect(await searchEmotes("rat")).toEqual({ sections: [], failed: ["7TV", "FFZ"] });
});

test("says which search failed, and nothing when all of them answered", () => {
  expect(searchFailureText([])).toBeNull();
  expect(searchFailureText(["7TV"])).toBe("Couldn't search 7TV. Try again in a minute.");
  expect(searchFailureText(["7TV", "FFZ"])).toBe("Couldn't search 7TV and FFZ. Try again in a minute.");
});
