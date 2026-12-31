import { expect, test } from "bun:test";
import { createTestClient, type TestRow } from "../../lib/test-client";
import { listLivePostsLeftOpen } from "./live";

const posted = { after: new Date("2026-10-01T00:00:00.000Z"), before: new Date("2026-10-03T12:00:00.000Z") };
const ENDED = "2026-10-03T10:00:00.000Z";

const post = (id: string, broadcaster: string, stream: string, extra: TestRow = {}): TestRow => ({
  id,
  broadcaster_id: broadcaster,
  stream_id: stream,
  posted_at: "2026-10-03T08:00:00.000Z",
  ended_at: null,
  ...extra,
});
const channel = (broadcaster_id: string, stream_id: string, is_live: boolean): TestRow => ({
  broadcaster_id,
  stream_id,
  is_live,
  stream_ended_at: is_live ? null : ENDED,
});

const leftOpen = async (posts: TestRow[], channels: TestRow[]) =>
  (await listLivePostsLeftOpen(createTestClient({ discord_live_posts: posts, broadcaster_live_status: channels }), posted)).map(({ post, endedAt }) => [post.id, endedAt]);

test("a post is left open when its stream is over, not while it is on", async () => {
  const posts = [post("over", "b1", "s1"), post("on", "b2", "s2")];
  expect(await leftOpen(posts, [channel("b1", "s1", false), channel("b2", "s2", true)])).toEqual([["over", ENDED]]);
});

test("the post of an earlier stream counts too, without the end of the later one", async () => {
  const posts = [post("earlier", "b1", "s1"), post("on", "b1", "s2")];
  expect(await leftOpen(posts, [channel("b1", "s2", true)])).toEqual([["earlier", null]]);
  expect(await leftOpen(posts, [channel("b1", "s2", false)])).toEqual([["earlier", null], ["on", ENDED]]);
});

test("a post that is ended, very old or just sent is left out", async () => {
  const posts = [
    post("ended", "b1", "s1", { ended_at: ENDED }),
    post("old", "b1", "s1", { posted_at: "2026-09-30T08:00:00.000Z" }),
    post("new", "b1", "s1", { posted_at: "2026-10-03T12:00:00.000Z" }),
  ];
  expect(await leftOpen(posts, [channel("b1", "s1", false)])).toEqual([]);
});
