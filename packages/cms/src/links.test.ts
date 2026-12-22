import { describe, expect, test } from "bun:test";
import { cell, paragraph, text } from "./__fixtures__/every-block";
import type { DocNode } from "./doc";
import { docLinks, linkAddress } from "./links";

const link = (value: string, href: string, ...marks: string[]): DocNode =>
  text(value, ...marks.map((type) => ({ type })), { type: "link", attrs: { href } });
const links = (...content: DocNode[]) => docLinks({ type: "doc", content }).map(({ href, text: label }) => [label, href]);

describe("docLinks", () => {
  test("reads links from headings, lists, tables and quotes, in order", () => {
    const inCell = { ...cell("x"), content: [paragraph(link("cell", "/blog/c"))] };
    expect(
      links(
        { type: "heading", attrs: { level: 2 }, content: [link("title", "/blog/a")] },
        { type: "bulletList", content: [{ type: "listItem", content: [paragraph("See ", link("item", "/blog/b"))] }] },
        { type: "table", content: [{ type: "tableRow", content: [inCell] }] },
      ),
    ).toEqual([
      ["title", "/blog/a"],
      ["item", "/blog/b"],
      ["cell", "/blog/c"],
    ]);
  });

  test("a link that is partly bold is one link, two next to each other are two", () => {
    expect(links(paragraph(link("set up ", "/blog/a"), link("OBS", "/blog/a", "bold"), link("mics", "/blog/b")))).toEqual([
      ["set up OBS", "/blog/a"],
      ["mics", "/blog/b"],
    ]);
    expect(links(paragraph(link("one", "/blog/a"), " and ", link("two", "/blog/a")))).toHaveLength(2);
  });

  test("reads the links typed into a challenge block, not its code or its own fields", () => {
    const steps = [{ title: "Start", body: "Read [the guide](/guides/a), type `[x](/guides/b)`." }];
    const attrs = { releaseSlug: "x", links: { modrinth: "https://modrinth.com/mod/x" } };
    expect(
      docLinks({
        type: "doc",
        content: [
          { type: "challengeQuickStart", attrs: { steps } },
          { type: "challengeDownload", attrs },
        ],
      }),
    ).toEqual([{ href: "/guides/a", text: "the guide", inField: true, path: [0], node: "challengeQuickStart" }]);
  });

  test("says where a link's text starts", () => {
    const list: DocNode = {
      type: "bulletList",
      content: [{ type: "listItem", content: [paragraph("See ", link("the ", "/blog/a"), link("mics", "/blog/a", "bold"))] }],
    };
    expect(docLinks({ type: "doc", content: [paragraph("Hi"), list] })).toMatchObject([
      { text: "the mics", path: [1, 0, 0, 1], node: "text" },
    ]);
  });
});

describe("linkAddress", () => {
  test("finds the post behind an address, with or without a site", () => {
    expect(linkAddress("/guides/set-up-obs#audio")).toEqual({ host: null, type: "guide", slug: "set-up-obs" });
    expect(linkAddress("/minecraft-challenges/lava/?ref=1")).toEqual({ host: null, type: "challenge", slug: "lava" });
    expect(linkAddress("https://Site.test/blog/news?x=/guides/a")).toEqual({ host: "site.test", type: "blog", slug: "news" });
    expect(linkAddress("/blog/Not%20A%20Slug")?.slug).toBe("Not A Slug");
  });

  test.each(["/guides", "/guides/", "/pricing", "/guides/a/b", "/guidesx/a", "#guides", "mailto:a@site.test", "/blog/%E0%A4%A"])(
    "%s isn't a post's address",
    (href) => expect(linkAddress(href)).toBeNull(),
  );
});
