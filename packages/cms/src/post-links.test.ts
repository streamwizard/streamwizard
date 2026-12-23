import { describe, expect, test } from "bun:test";
import { paragraph, text } from "./__fixtures__/every-block";
import type { Doc } from "./doc";
import { linkedPostIds, withKnownPostIds, withoutNewPostIds, withPostIds, withPostPaths } from "./post-links";

const [A, B] = ["aaaaaaaa-0000-4000-8000-000000000001", "bbbbbbbb-0000-4000-8000-000000000002"];
const HOST = "site.test";

const doc = (...links: [href: string, postId?: string][]): Doc => ({
  type: "doc",
  content: links.map(([href, postId]) =>
    paragraph("See ", text("this", { type: "link", attrs: postId ? { href, postId } : { href } })),
  ),
});

describe("withPostIds", () => {
  test("fills in, replaces and takes away, and leaves the rest of the value alone", () => {
    const sections = [{ title: "One", body: doc(["/blog/b"], ["/pricing", A]) }];
    const filled = withPostIds(
      { title: "Post", body: doc(["/blog/a"], ["/blog/a", B]), sections },
      { "/blog/a": { postId: A }, [`${B} /blog/a`]: { postId: B }, "/blog/b": {} },
    );
    expect(filled).toEqual({
      title: "Post",
      body: doc(["/blog/a", A], ["/blog/a", B]),
      sections: [{ title: "One", body: doc(["/blog/b"], ["/pricing"]) }],
    });
  });

  test("gives the same value back when nothing changes", () => {
    const body = doc(["/blog/a", A], ["https://twitch.tv/x"]);
    expect(withPostIds(body, { [`${A} /blog/a`]: { postId: A } })).toBe(body);
  });
});

describe("withoutNewPostIds", () => {
  const same = (a: Doc, b: Doc) => {
    const [x, y] = withoutNewPostIds(a, b);
    return Bun.deepEquals(x, y);
  };

  test("an id that one side doesn't have isn't a change, whichever side that is", () => {
    expect(same(doc(["/blog/a"]), doc(["/blog/a", A]))).toBe(true);
    expect(same(doc(["/blog/a", A], ["/blog/b"]), doc(["/blog/a"], ["/blog/b", B]))).toBe(true);
  });

  test("another post or another address is", () => {
    expect(same(doc(["/blog/a", A]), doc(["/blog/a", B]))).toBe(false);
    expect(same(doc(["/blog/a", A]), doc(["/blog/b", A]))).toBe(false);
  });

  test("without ids nothing is copied", () => {
    const [a, b] = [doc(["/blog/a"]), doc(["/blog/b"])];
    expect(withoutNewPostIds(a, b)[0]).toBe(a);
  });
});

describe("withKnownPostIds", () => {
  test("keeps the ids the post had, puts back the ones that were left out, and takes no others", () => {
    const known = doc(["/blog/a", A], ["/blog/b"]);
    expect(withKnownPostIds(doc(["/blog/a", A], ["/blog/a"], ["/blog/a", B], ["/blog/b", B]), known)).toEqual(
      doc(["/blog/a", A], ["/blog/a", A], ["/blog/a", A], ["/blog/b"]),
    );
    expect(withKnownPostIds(doc(["/blog/a", A]), null)).toEqual(doc(["/blog/a"]));
  });
});

describe("the address on the site", () => {
  const paths = new Map([[A, "/guides/new-name"]]);
  const href = (link: string, postId: string, host: string | null = HOST) =>
    withPostPaths(doc([link, postId]), paths, host).content[0]!.content![1]!.marks![0]!.attrs!.href;

  test("is where the post lives now, with the rest of the link as it was", () => {
    expect(href("/guides/old", A)).toBe("/guides/new-name");
    expect(href("/guides/old/?ref=1#audio", A)).toBe("/guides/new-name?ref=1#audio");
    expect(href("https://site.test/guides/old#audio", A)).toBe("https://site.test/guides/new-name#audio");
  });

  test("is the stored one for a post that isn't live, another site, or a page that isn't a post", () => {
    expect(href("/guides/old", B)).toBe("/guides/old");
    expect(href("https://other.test/guides/old", A)).toBe("https://other.test/guides/old");
    expect(href("https://site.test/guides/old", A, null)).toBe("https://site.test/guides/old");
    expect(href("/pricing", A)).toBe("/pricing");
  });

  test("only asks for posts a link can go to", () => {
    const docs = [doc(["/guides/old", A], ["/guides/old", A]), doc(["/pricing", B], ["https://other.test/blog/b", B], ["/blog/c"])];
    expect(linkedPostIds({ body: docs[0], sections: docs }, HOST)).toEqual([A]);
  });
});
