import { afterAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { NextRequest } from "next/server";
import type { ResourceOptions } from "@repo/twitch-assets/request";
import { resetLookupLimits } from "@/lib/twitch/lookup-limits";

let userId: string;
const realServer = { ...(await import("@repo/supabase/next/server")) };
mock.module("@repo/supabase/next/server", () => ({
  ...realServer,
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: userId } }, error: null }) } }),
}));
const channelRead = spyOn(await import("@repo/supabase/queries/users/user"), "getTwitchUserIdByUserId").mockResolvedValue("1001");
const assets = await import("@repo/twitch-assets/request");
/** Stands in for the resolvers, and asks the limits the way they do. */
const answer = spyOn(assets, "answerSharedResource").mockImplementation(
  async (resource, _channel, _params, { usersLimit }: ResourceOptions = {}) => {
    if (resource === "users" && usersLimit?.isLimited()) return { error: "Rate limited", status: 429 };
    return { data: { fetched: usersLimit?.allowFetch() }, cacheControl: "no-store" };
  },
);
afterAll(() => {
  mock.restore();
  resetLookupLimits();
  mock.module("@repo/supabase/next/server", () => realServer);
});

const search = spyOn(await import("@repo/twitch-assets"), "searchEmotes");
const { GET } = await import("./route");
const get = (resource: string, query = "ids=5") =>
  GET(new NextRequest(`https://app.example/api/twitch/assets/${resource}?${query}`), { params: Promise.resolve({ resource }) });

describe("Twitch asset route limits", () => {
  beforeEach(() => {
    resetLookupLimits();
    answer.mockClear();
  });

  it("refuses lookup 61 of users within a minute, and still answers the other widgets", async () => {
    userId = "user-lookups";
    for (let n = 1; n <= 60; n++) expect((await get("users")).status).toBe(200);
    expect((await get("users")).status).toBe(429);
    expect((await get("badges")).status).toBe(200);
  });

  it("answers with the users we have once the shared lookups are spent", async () => {
    const fetched: unknown[] = [];
    for (let n = 0; n < 5; n++) {
      userId = `viewer-${n}`;
      for (let i = 0; i < 60; i++) fetched.push(((await (await get("users")).json()) as { fetched: boolean }).fetched);
    }
    expect(fetched.filter(Boolean)).toHaveLength(240);
    expect(fetched).toHaveLength(300);
  });

  it("refuses a user who asks more than 240 times a minute, and nobody else", async () => {
    userId = "user-requests";
    for (let n = 1; n <= 240; n++) expect((await get("stream")).status).toBe(200);
    const refused = await get("stream");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).toBe("60");
    expect(answer).toHaveBeenCalledTimes(240);

    userId = "someone-else";
    expect((await get("stream")).status).toBe(200);
  });
});

describe("Twitch asset route channel", () => {
  it("refuses an account without a channel, and answers an error when the channel can't be read", async () => {
    userId = "user-channel";
    channelRead.mockResolvedValueOnce(null);
    expect((await get("badges")).status).toBe(403);
    channelRead.mockRejectedValueOnce(new Error("statement timeout"));
    expect((await get("badges")).status).toBe(502);
  });
});

describe("Twitch asset route emote search", () => {
  it("answers an error when the provider didn't, and no emotes when there are none", async () => {
    userId = "user-search";
    search.mockResolvedValueOnce(null);
    expect((await get("emote_search", "provider=7tv&q=rat")).status).toBe(502);
    search.mockResolvedValueOnce([]);
    const none = await get("emote_search", "provider=7tv&q=rat");
    expect(none.status).toBe(200);
    expect(await none.json()).toEqual({ emotes: [] });
  });
});
