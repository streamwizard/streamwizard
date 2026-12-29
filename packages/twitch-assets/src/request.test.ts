import { beforeEach, describe, expect, mock, test } from "bun:test";

const lookups: string[][] = [];
let pick: { stream_id: string; is_live: boolean; started_at: string | null } | null = null;

mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    goals = { getCreatorGoals: async () => [] };
    search = {
      lookupUsers: async (ids: string[]) => {
        lookups.push(ids);
        return ids.map((id) => ({ id, login: `u${id}`, display_name: `U${id}`, profile_image_url: "" }));
      },
    };
  },
}));
mock.module("@repo/supabase/queries/assets/cache", () => ({
  selectCachedAsset: async () => ({ data: null, error: null }),
  upsertCachedAsset: async () => ({ error: null }),
}));
mock.module("@repo/supabase/queries/stream/credits", () => ({
  selectCreditsStream: async () => pick,
  selectCreditsEventRows: async () => [],
  selectStreamPeakViewers: async () => null,
}));

let account: { data: { user_id: string } | null; error: Error | null };
mock.module("@repo/supabase/queries/users/user", () => ({ getTwitchIntegrationByBroadcasterId: async () => account }));
mock.module("@repo/supabase/queries/commands/viewer-queue", () => ({ getOverlayQueue: async (_client: unknown, userId: string) => ({ open: true, playing: [userId] }) }));

const { answerSharedResource, isSharedResource } = await import("./request");

const ask = (resource: string, query = "", options?: Parameters<typeof answerSharedResource>[3]) => {
  if (!isSharedResource(resource)) throw new Error(`${resource} is not shared`);
  return answerSharedResource(resource, "77", new URLSearchParams(query), options);
};

beforeEach(() => {
  lookups.length = 0;
  pick = null;
});

test("knows its own resources only", () => {
  expect(["badges", "users", "labels"].every(isSharedResource)).toBe(true);
  expect(["emote_library", "followers", "toString", ""].some(isSharedResource)).toBe(false);
});

test("live numbers are never cached", async () => {
  expect(await ask("goals")).toEqual({ data: { missing_scope: false, goals: [] }, cacheControl: "no-store" });
});

test("refuses an emote provider it doesn't know", async () => {
  expect(await ask("emotes", "provider=nope")).toEqual({ error: "Unknown provider", status: 400 });
});

describe("users", () => {
  test("refuses missing, malformed and too many ids without counting them", async () => {
    let asked = 0;
    const usersLimit = { isLimited: () => ++asked > 0, allowFetch: () => true };
    const tooMany = Array.from({ length: 101 }, (_, i) => i + 1).join(",");
    for (const query of ["", "ids=,%20,", "ids=1,abc", `ids=${tooMany}`]) {
      expect(await ask("users", query, { usersLimit })).toMatchObject({ status: 400 });
    }
    expect([asked, lookups.length]).toEqual([0, 0]);
  });

  test("answers 429 past the limit and leaves Helix alone once the budget is gone", async () => {
    const limited = { isLimited: () => true, allowFetch: () => true };
    expect(await ask("users", "ids=501", { usersLimit: limited })).toEqual({ error: "Rate limited", status: 429 });
    const noBudget = { isLimited: () => false, allowFetch: () => false };
    expect(await ask("users", "ids=501", { usersLimit: noBudget })).toMatchObject({ data: { users: {} } });
    expect(lookups).toEqual([]);
  });

  test("looks the ids up when nothing limits it", async () => {
    expect(await ask("users", "ids=502, 503")).toMatchObject({
      data: { users: { "502": { login: "u502" }, "503": { login: "u503" } } },
      cacheControl: "private, max-age=60",
    });
  });
});

describe("credits", () => {
  test("refuses a stream id that isn't a number, and one that isn't the broadcaster's", async () => {
    expect(await ask("credits", "stream=abc")).toMatchObject({ status: 400 });
    expect(await ask("credits", "stream=9")).toEqual({ error: "Stream not found", status: 404 });
  });

  test("are cached only once the stream has ended", async () => {
    pick = { stream_id: "9", is_live: true, started_at: null };
    expect(await ask("credits", "stream=9")).toMatchObject({ cacheControl: "no-store" });
    pick = { stream_id: "10", is_live: false, started_at: null };
    expect(await ask("credits", "stream=10")).toMatchObject({ cacheControl: "private, max-age=300" });
  });
});

describe("queue", () => {
  test("is the queue of the broadcaster's own account, never cached", async () => {
    account = { data: { user_id: "user-77" }, error: null };
    expect(await ask("queue")).toEqual({ data: { open: true, playing: ["user-77"] }, cacheControl: "no-store" } as never);
  });

  test("is empty without an account, and an error when that can't be read", async () => {
    account = { data: null, error: null };
    expect(await ask("queue")).toMatchObject({ data: { open: false, playing: [], waiting: 0 } });
    account = { data: null, error: new Error("down") };
    expect(ask("queue")).rejects.toThrow("down");
  });
});
