import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { TwitchApi } from "@repo/twitch-api";
import type { AuthContext } from "@/lib/auth";
import { resetLookupLimits } from "@/lib/twitch/lookup-limits";

let userId: string;
const client = Object.getPrototypeOf(new TwitchApi(null).search) as TwitchApi["search"];
const search = spyOn(client, "searchChannels").mockResolvedValue([]);
const lookup = spyOn(client, "lookupUserByLogin").mockResolvedValue(undefined);
spyOn(await import("@/lib/auth"), "tryAuthContext").mockImplementation(
  async () => ({ user: { id: userId }, broadcasterId: "1" }) as AuthContext,
);
afterAll(() => {
  mock.restore();
  resetLookupLimits();
});
beforeEach(() => {
  resetLookupLimits();
  search.mockClear();
  lookup.mockClear();
});

const { searchTwitchChannels, lookupTwitchViewer } = await import("./search");
const { findTwitchChannels } = await import("../workflows/twitch-lookup");

test("search 61 within a minute is refused with a message, and never reaches Twitch", async () => {
  userId = "busy";
  for (let n = 1; n <= 60; n++) expect(await searchTwitchChannels("name")).toEqual([]);
  for (let n = 61; n <= 500; n++) {
    expect(await searchTwitchChannels("name")).toEqual({ error: expect.stringContaining("a lot of searching") });
  }
  expect((await lookupTwitchViewer("someone")).error).toContain("a lot of searching");
  expect(search).toHaveBeenCalledTimes(60);
  expect(lookup).not.toHaveBeenCalled();

  userId = "someone else";
  expect(await searchTwitchChannels("name")).toEqual([]);
});

test("a name typed in the workflow builder counts too, unless its answer is still known", async () => {
  userId = "builder";
  for (let n = 1; n <= 60; n++) expect((await findTwitchChannels(`name${n}`)).error).toBeNull();
  expect((await findTwitchChannels("name61")).error).toContain("a lot of searching");
  expect((await findTwitchChannels("name1")).error).toBeNull();
  expect(search).toHaveBeenCalledTimes(60);
});

test("all users together leave most of the shared Twitch budget for the rest", async () => {
  for (let n = 0; n < 10; n++) {
    userId = `user-${n}`;
    for (let i = 0; i < 60; i++) await searchTwitchChannels("name");
  }
  expect(await searchTwitchChannels("name")).toHaveProperty("error");
  userId = "newcomer";
  expect(await searchTwitchChannels("name")).toEqual({ error: "Everyone is searching Twitch at once. Try again in a minute." });
  expect(search).toHaveBeenCalledTimes(240);
});
