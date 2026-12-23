import { describe, expect, test } from "bun:test";
import type { Doc } from "../doc";
import type { ContentDraft } from "../draft/content-draft";
import { linkFindings, linksToCheck, type LinkCheck, type LinkTarget } from "./link-check";
import { emptyDoc, linkDoc as body, readyDraft } from "./post.fixture";
import { canPublish, publishReadiness } from "./readiness";

const draft = (overrides: Partial<ContentDraft>): ContentDraft => readyDraft({ slug: "this-post", sections: [], ...overrides });
const section = (doc: Doc) => ({ id: crypto.randomUUID(), title: "Step", anchor: null, body: doc });

const find = (href: string, target: LinkTarget) =>
  linkFindings("blog", draft({ body: body(["alerts", href]) }), { [href]: target });

describe("linksToCheck", () => {
  test("asks about each address to a post once, sections included, and about nothing else", () => {
    const post = draft({
      body: body(["a", "/blog/a"], ["again", "/blog/a"], ["plans", "/pricing"], ["out", "https://twitch.tv/x"]),
      sections: [section(body(["b", "/guides/b#audio"]))],
    });
    expect(linksToCheck("guide", post)).toEqual(["/blog/a", "/guides/b#audio"]);
    expect(linksToCheck("blog", post)).toEqual(["/blog/a"]);
  });

  test("the same address for two posts is two questions, and each link gets its own answer", () => {
    const [mark] = body(["alerts", "/blog/a"]).content[0]!.content![0]!.marks!;
    const byId = (postId: string) => ({ type: "text", text: postId, marks: [{ ...mark!, attrs: { href: "/blog/a", postId } }] });
    const post = draft({ body: { type: "doc", content: [{ type: "paragraph", content: [byId("one"), byId("two")] }] } });
    expect(linksToCheck("blog", post)).toEqual(["one /blog/a", "two /blog/a"]);
    const off: LinkTarget = { state: "off", path: "/blog/b", title: "B", reason: "archived" };
    const findings = linkFindings("blog", post, { "one /blog/a": { state: "live", path: "/blog/c" }, "two /blog/a": off });
    expect(findings.map((finding) => finding.message)).toEqual([
      'The link "two" goes to "B", which is archived. Readers get a missing page.',
    ]);
  });
});

describe("linkFindings", () => {
  test("a live post is fine, and so is one that hasn't been looked up yet", () => {
    expect(find("/blog/a", { state: "live", path: "/blog/a" })).toEqual([]);
    expect(linkFindings("blog", draft({ body: body(["a", "/blog/a"]) }), {})).toEqual([]);
  });

  test("an old address is a warning with the new one, anchor kept", () => {
    expect(find("/blog/old?ref=1#mics", { state: "moved", path: "/blog/old", title: "Alerts", to: "/blog/new" })).toEqual([
      {
        code: "link_moved",
        severity: "warning",
        message: 'The link "alerts" uses an old address of "Alerts". It still works, but update it.',
        update: { from: "/blog/old?ref=1#mics", to: "/blog/new?ref=1#mics" },
        place: { kind: "block", path: [0, 0], node: "text" },
      },
    ]);
  });

  test("an old address inside a challenge block has no button", () => {
    const steps = [{ title: "", body: "Read [this](/blog/old)." }];
    const post = draft({ body: { type: "doc", content: [{ type: "challengeQuickStart", attrs: { steps } }] } });
    const [finding] = linkFindings("challenge", post, {
      "/blog/old": { state: "moved", path: "/blog/old", title: "Alerts", to: "/blog/new" },
    });
    expect(finding).toMatchObject({
      severity: "warning",
      update: undefined,
      place: { kind: "block", path: [0], node: "challengeQuickStart" },
    });
  });

  test.each([
    ["draft", "is still a draft"],
    ["scheduled", "is scheduled but not live yet"],
    ["archived", "is archived"],
    ["trashed", "is in the trash"],
    ["renamed", "isn't at that address until its changes are published"],
  ] as const)("a post that is off the site (%s) is a warning", (reason, words) => {
    expect(find("/blog/a", { state: "off", path: "/blog/a", title: "Alerts", reason })).toEqual([
      {
        code: "link_off_site",
        severity: "warning",
        message: `The link "alerts" goes to "Alerts", which ${words}. Readers get a missing page.`,
        place: { kind: "block", path: [0, 0], node: "text" },
      },
    ]);
  });

  test("a post that doesn't exist is an error that names the section, once per section", () => {
    const post = draft({
      body: emptyDoc(),
      sections: [section(emptyDoc()), section(body(["alerts", "/blog/a"], ["again", "/blog/a"]))],
    });
    expect(linkFindings("guide", post, { "/blog/a": { state: "missing", path: "/blog/a" } })).toEqual([
      {
        code: "link_missing",
        severity: "error",
        message: 'The link "alerts" goes to a post that doesn\'t exist: /blog/a. Change the link or remove it.',
        place: { kind: "block", section: 1, path: [0, 0], node: "text" },
      },
    ]);
  });

  test("a post can link to itself before it is live", () => {
    expect(find("/blog/this-post#top", { state: "missing", path: "/blog/this-post" })).toEqual([]);
  });

  test("a failed lookup is a warning, and only when there is a link to check", () => {
    const failed = linkFindings("blog", draft({ body: body(["a", "/blog/a"]) }), null);
    expect(failed).toEqual([
      {
        code: "links_unchecked",
        severity: "warning",
        message: "Couldn't check the links to other posts. You can still publish.",
        place: null,
      },
    ]);
    expect(linkFindings("blog", draft({ body: body(["plans", "/pricing"]) }), null)).toEqual([]);
  });
});

describe("publishReadiness", () => {
  const items = (links: LinkCheck) => publishReadiness("blog", draft({ body: body(["alerts", "/blog/a"]) }), { links });
  const about = (links: LinkCheck) => items(links).filter((item) => /The link "|the links/.test(item.message));

  test("only a link to nothing blocks", () => {
    expect(canPublish(about({ "/blog/a": { state: "missing", path: "/blog/a" } }))).toBe(false);
    const drafted: LinkCheck = { "/blog/a": { state: "off", path: "/blog/a", title: "A", reason: "draft" } };
    expect(about(drafted)).toHaveLength(1);
    expect(canPublish(about(drafted))).toBe(true);
    expect(canPublish(about(null))).toBe(true);
  });
});
