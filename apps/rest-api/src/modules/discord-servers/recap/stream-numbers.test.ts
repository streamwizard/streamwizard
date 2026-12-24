import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import type { CreditsEventRow } from "@repo/schemas/widgets/credits";

mock.module("@repo/supabase", () => ({ supabase: {} }));
const credits = await import("@repo/supabase/queries/stream/credits");
const analytics = await import("@repo/supabase/queries/stream/analytics");
const users = await import("@repo/supabase/queries/users/user");
const { readStreamNumbers } = await import("./stream-numbers");

interface Stream {
  startedAt: string | null;
  events: CreditsEventRow[];
  peak: number | null;
  sample: { offset_seconds: number; title: string | null; game_name: string | null } | null;
}
let streams: Record<string, Stream> = {};
let liveRow: Record<string, unknown> | null = null;
let scopes: string[] | null = null;

const stream = (values: Partial<Stream> = {}): Stream => ({ startedAt: "2027-03-01T19:00:00Z", events: [], peak: null, sample: null, ...values });
const event = (type: string, person: number, data: Record<string, unknown> = {}, at = "2027-03-01T19:30:00Z"): CreditsEventRow => ({
  event_type: type,
  event_data: { user_id: `${person}`, user_login: `viewer${person}`, user_name: `Viewer${person}`, ...data } as never,
  created_at: at,
  offset_seconds: 0,
});
const follow = (person: number) => event("channel.follow", person);

beforeEach(() => {
  [streams, liveRow, scopes] = [{}, null, null];
  spyOn(credits, "selectCreditsStream").mockImplementation(async (_, _channel, id) =>
    id && streams[id] ? { stream_id: id, is_live: false, started_at: streams[id].startedAt } : null,
  );
  spyOn(credits, "selectCreditsEventRows").mockImplementation(async (_, id) => streams[id]?.events ?? []);
  spyOn(credits, "selectStreamPeakViewers").mockImplementation(async (_, id) => streams[id]?.peak ?? null);
  spyOn(analytics, "getLastViewerSample").mockImplementation(async (_, id) => streams[id]?.sample ?? null);
  spyOn(analytics, "getLatestStreamForBroadcaster").mockImplementation(async () => liveRow as never);
  spyOn(users, "getTwitchLinkByUserId").mockImplementation(async () => ({ twitch_user_id: "ann", twitch_scopes: scopes }));
});
afterEach(() => {
  mock.restore();
});

const read = (streamIds: string[] = ["s1"], hasSubs = true) =>
  readStreamNumbers({ broadcasterId: "ann", userId: "user-ann", hasSubs }, streamIds);

describe("followers and subs", () => {
  it("counts everybody once over all parts, gifted subs by the gift, and no resubs", async () => {
    streams = {
      s1: stream({
        events: [
          follow(1),
          follow(2),
          event("channel.subscribe", 3, { is_gift: false }),
          event("channel.subscription.gift", 4, { total: 5 }),
          ...[10, 11, 12, 13, 14].map((person) => event("channel.subscribe", person, { is_gift: true })),
          event("channel.subscription.message", 5, { cumulative_months: 7 }),
        ],
      }),
      s2: stream({ events: [follow(2), follow(6)] }),
    };
    expect(await read(["s1", "s2"])).toMatchObject({ newFollowers: 3, newSubs: 6 });
  });

  it("are 0 when others did something and nobody followed, and unknown when we heard of nobody", async () => {
    streams = { s1: stream({ events: [event("channel.cheer", 1, { bits: 100 })] }) };
    expect(await read()).toMatchObject({ newFollowers: 0, newSubs: 0 });
    streams = { s1: stream({ events: [event("stream.offline", 0)] }) };
    expect(await read()).toMatchObject({ newFollowers: null, newSubs: null });
  });

  it("are unknown without the permission to see them", async () => {
    streams = { s1: stream({ events: [follow(1), event("channel.subscribe", 2, { is_gift: false })] }) };
    scopes = ["channel:read:subscriptions"];
    expect(await read()).toMatchObject({ newFollowers: null, newSubs: 1 });
    scopes = ["moderator:read:followers"];
    expect(await read()).toMatchObject({ newFollowers: 1, newSubs: null });
  });

  it("says nothing about subs for a channel that can't have them", async () => {
    streams = { s1: stream({ events: [follow(1)] }) };
    expect((await read(["s1"], false)).newSubs).toBeNull();
  });
});

describe("how long it was", () => {
  it("is up to the end on the live row, like on the stream page", async () => {
    streams = { s1: stream({ sample: { offset_seconds: 3000, title: null, game_name: null } }) };
    liveRow = { stream_id: "s1", stream_started_at: "2027-03-01T19:00:00Z", stream_ended_at: "2027-03-01T20:00:00Z", title: null, category_name: null };
    expect((await read()).lengthSeconds).toBe(3600);
  });

  it("is up to the last thing we saw for a part that isn't on the live row any more", async () => {
    streams = {
      s1: stream({ events: [follow(1)], sample: { offset_seconds: 3000, title: null, game_name: null } }),
      s2: stream({ startedAt: "2027-03-01T20:00:00Z", events: [event("stream.offline", 0, {}, "2027-03-01T20:10:00Z")] }),
    };
    expect((await read(["s1", "s2"])).lengthSeconds).toBe(3000 + 600);
  });

  it("is unknown when one part is", async () => {
    streams = { s1: stream({ sample: { offset_seconds: 3000, title: null, game_name: null } }), s2: stream({ startedAt: null }) };
    expect((await read(["s1", "s2"])).lengthSeconds).toBeNull();
  });
});

it("takes the most viewers of all parts, and the title and game of the last", async () => {
  streams = {
    s1: stream({ peak: 90, sample: { offset_seconds: 1, title: "First", game_name: "Chess" } }),
    s2: stream({ peak: 40 }),
  };
  liveRow = { stream_id: "s2", stream_started_at: null, stream_ended_at: null, title: "Second", category_name: "Just Chatting" };
  expect(await read(["s1", "s2"])).toMatchObject({ peakViewers: 90, title: "Second", game: "Just Chatting" });
  streams.s1 = stream();
  streams.s2 = stream();
  expect((await read(["s1", "s2"])).peakViewers).toBeNull();
});
