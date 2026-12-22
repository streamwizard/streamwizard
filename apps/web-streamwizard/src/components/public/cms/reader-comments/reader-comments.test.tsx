import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReaderComment } from "@/schemas/reader-comments";

let open: boolean;
let asked: string[];
const real = { ...(await import("@/server/reader-comments/public-comments")) };
mock.module("@/server/reader-comments/public-comments", () => ({
  ...real,
  publicComments: {
    ...real.publicComments,
    isOpen: async (id: string) => {
      asked.push(id);
      return open;
    },
  },
}));
afterAll(() => mock.module("@/server/reader-comments/public-comments", () => real));
const { ReaderComments } = await import("./reader-comments");
const { CommentItem } = await import("./comment-item");
const { CommentsEntry } = await import("./comments-panel");
const { appendPage } = await import("@/hooks/reader-comments/use-reader-comments");

const comment: ReaderComment = {
  id: "c1",
  name: "lee",
  team: false,
  body: "Hello",
  posted_at: "2026-12-22T10:00:00Z",
  state: "visible",
  mine: false,
};
const item = (change: Partial<ReaderComment> = {}, canReport = true) =>
  renderToStaticMarkup(<CommentItem comment={{ ...comment, ...change }} canReport={canReport} onDeleted={() => {}} />);

beforeEach(() => {
  open = true;
  asked = [];
});

describe("under a post", () => {
  test("nothing at all until an admin opened the comments", async () => {
    open = false;
    expect(await ReaderComments({ contentId: "p1", type: "blog", slug: "a" })).toBeNull();
    expect(asked).toEqual(["p1"]);
  });

  test("never under a challenge", async () => {
    expect(await ReaderComments({ contentId: "p1", type: "challenge", slug: "a" })).toBeNull();
  });

  test("the page holds a frame that search engines don't quote, and no comments", async () => {
    const html = renderToStaticMarkup(await ReaderComments({ contentId: "p1", type: "guide", slug: "a" }));
    expect(html).toMatch(/^<section id="comments"[^>]* data-nosnippet=""/);
    expect(html).not.toContain("<form");
  });
});

describe("one comment", () => {
  test("is shown as typed: no HTML, no links", () => {
    const html = item({ body: '<img src=x onerror="a()"> https://spam.example', name: "<b>lee</b>" });
    expect(html).toContain("&lt;img src=x onerror=&quot;a()&quot;&gt; https://spam.example");
    expect(html).toContain("&lt;b&gt;lee&lt;/b&gt;");
    expect(html).not.toMatch(/<(a|img|b)[ >]/);
  });

  test("a name and a text keep their own direction, and long words break", () => {
    const html = item({ name: "نور", body: "شكرا" });
    expect(html).toMatch(/<bdi [^>]*>نور<\/bdi>/);
    expect(html).toMatch(/<p dir="auto" class="[^"]*overflow-hidden[^"]*\[overflow-wrap:anywhere\][^"]*">شكرا/);
  });

  test("only the database says who is on the team, not the name", () => {
    expect(item({ name: "StreamWizard" })).not.toContain("StreamWizard team");
    expect(item({ team: true })).toContain("StreamWizard team");
  });

  test("you delete your own and report someone else's", () => {
    expect(item({ mine: true })).toContain(">Delete<");
    expect(item({ mine: true })).not.toContain(">Report<");
    expect(item()).toContain(">Report<");
    expect(item()).not.toContain(">Delete<");
    expect(item({}, false)).not.toContain("<button");
  });

  test("your own says when others can't see it", () => {
    expect(item({ mine: true, state: "waiting" })).toContain("Waiting for approval. Only you can see this.");
    expect(item({ mine: true, state: "hidden" })).toContain("We took this one down.");
    expect(item({ mine: true })).not.toContain("Only you");
  });
});

test("the form is for a signed-in reader with a Twitch name who isn't blocked", () => {
  const entry = (viewer: { name: string | null; blocked: boolean } | null) =>
    renderToStaticMarkup(
      <CommentsEntry viewer={viewer} signIn="[sign in]">
        {(name) => `[form for ${name}]`}
      </CommentsEntry>,
    );
  expect(entry({ name: "lee", blocked: false })).toBe("[form for lee]");
  expect(entry(null)).toContain("[sign in]");
  expect(entry({ name: "lee", blocked: true })).toContain("can&#x27;t comment here anymore");
  expect(entry({ name: null, blocked: false })).toContain("your account has none");
});

test("a comment that moved to the next page isn't shown twice", () => {
  const [a, b, c] = ["a", "b", "c"].map((id) => ({ ...comment, id })) as [ReaderComment, ReaderComment, ReaderComment];
  expect(appendPage([a, b], [b, c]).map((one) => one.id)).toEqual(["a", "b", "c"]);
});
