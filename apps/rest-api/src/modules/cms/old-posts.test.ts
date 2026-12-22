import { describe, expect, it } from "bun:test";
import { LISTED_POSTS, reportOldPosts, type OldPost, type OldPostsDeps } from "@/modules/cms/old-posts";

const NOW = Date.parse("2026-12-28T04:00:00Z");
const post = (n: number, views: number): OldPost => ({
  id: `post-${n}`,
  type: "guide",
  slug: `guide-${n}`,
  title: `Guide ${n}`,
  updatedAt: "2026-03-01T10:00:00+00:00",
  views,
});

function harness(posts: OldPost[], sent = true) {
  const asked: string[] = [];
  const messages: Parameters<OldPostsDeps["send"]>[0][] = [];
  const run = () =>
    reportOldPosts({
      find: async (before) => {
        asked.push(before);
        return posts;
      },
      send: async (payload) => {
        messages.push(payload);
        return sent;
      },
      siteUrl: "https://streamwizard.test",
      now: () => NOW,
    });
  return { run, asked, messages };
}

describe("old posts", () => {
  it("asks for posts that weren't updated for 180 days and names the most read first", async () => {
    const { run, asked, messages } = harness([post(1, 4), post(2, 90)]);
    expect(await run()).toBe(2);
    expect(asked).toEqual(["2026-07-01T04:00:00.000Z"]);
    expect(messages[0]).toMatchObject({ days: 180, total: 2 });
    expect(messages[0]!.posts[0]).toEqual({
      content_id: "post-2",
      content_type: "guide",
      title: "Guide 2",
      url: "https://streamwizard.test/guides/guide-2",
      updated_at: "2026-03-01T10:00:00+00:00",
      views: 90,
    });
  });

  it("sends nothing when every post is up to date", async () => {
    const { run, messages } = harness([]);
    expect(await run()).toBe(0);
    expect(messages).toEqual([]);
  });

  it("lists what fits and counts the rest", async () => {
    const { run, messages } = harness(Array.from({ length: 14 }, (_, n) => post(n, n + 1)));
    await run();
    expect(messages[0]!.posts).toHaveLength(LISTED_POSTS);
    expect(messages[0]!.total).toBe(14);
  });

  it("counts for nothing when this month already had its message", async () => {
    expect(await harness([post(1, 4)], false).run()).toBe(0);
  });
});
