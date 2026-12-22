import { describe, expect, it, test } from "bun:test";
import { CHALLENGE_BLOCKS } from "../challenge-blocks";
import type { ContentType } from "../content-types";
import type { Doc, DocNode } from "../doc";
import type { ContentDraft } from "../draft/content-draft";
import { FIXTURE_ID as ID, emptyDoc, readyDraft as ready } from "./post.fixture";
import { blockingProblems, canPublish, itemSection, publishReadiness, type CheckCode, type ReadinessItem } from "./readiness";

const errors = (
  draft: ContentDraft,
  type: ContentType = "guide",
  coverAlt?: { alt: string; decorative: boolean } | null,
) =>
  publishReadiness(type, draft, { coverAlt })
    .filter((item) => item.severity === "error")
    .map((item) => item.message);

describe("publishReadiness", () => {
  it("passes a complete guide", () => {
    const items = publishReadiness("guide", ready(), { coverAlt: { alt: "OBS", decorative: false } });
    expect(items).toEqual([]);
    expect(canPublish(items)).toBe(true);
  });

  it("blocks on the basics", () => {
    expect(errors(ready({ title: " ", authorIds: [], excerpt: "", coverAssetId: null }))).toEqual([
      "Add a title.",
      "Add at least one author.",
      "Write an excerpt: it shows on cards, in search results and in link previews.",
      "Pick a cover image.",
    ]);
  });

  it("refuses the placeholder slug", () => {
    expect(errors(ready({ slug: "untitled-1a2b3c4d" }))).toEqual(["Give it a real slug: it becomes the page's URL."]);
  });

  it("warns about a social image the share card can't show", () => {
    const messages = (socialImageType?: string, ogAssetId: string | null = ID) =>
      publishReadiness("guide", ready({ ogAssetId }), { socialImageType });
    for (const type of ["image/webp", "image/gif", "image/avif"]) {
      expect(messages(type)).toEqual([
        {
          code: "social_image_type",
          place: { kind: "field", field: "ogAssetId" },
          severity: "warning",
          message: "Link previews can't show this social image, so they use the generated card. Pick a PNG or JPG.",
        },
      ]);
    }
    for (const type of ["image/png", "image/jpeg", undefined]) expect(messages(type)).toEqual([]);
    expect(messages("image/webp", null)).toEqual([]);
  });

  it("needs alt text on the cover when it is known", () => {
    expect(errors(ready(), "guide", null)).toContain("The cover image needs alt text.");
    expect(errors(ready(), "guide", { alt: "", decorative: false })).toContain("The cover image needs alt text.");
    expect(errors(ready(), "guide", { alt: "", decorative: true })).toEqual([]);
  });

  it("says which table has no header row, so the editor can go there and offer to fix it", () => {
    const cell: DocNode = { type: "tableCell", content: [{ type: "paragraph" }] };
    const table: DocNode = { type: "table", content: [{ type: "tableRow", content: [cell] }] };
    const body: Doc = { ...emptyDoc(), content: [{ type: "paragraph" }, table] };
    const items = publishReadiness("guide", ready({ sections: [{ id: ID, title: "Install", anchor: null, body }] }));
    expect(items).toMatchObject([
      {
        code: "table_without_header",
        severity: "warning",
        place: { kind: "block", section: 0, path: [1], node: "table" },
      },
    ]);
  });

  it("names untitled guide sections", () => {
    const items = publishReadiness("guide", ready({ sections: [{ id: ID, title: "", anchor: null, body: emptyDoc() }] }));
    expect(items).toContainEqual({
      code: "section_title_missing",
      severity: "error",
      message: "Section 1 needs a title.",
      place: { kind: "section", section: 0 },
    });
  });

  it("blocks on a slug that is taken, not on one another draft also has", () => {
    const items = (kind: "taken" | "moved" | "draft") =>
      publishReadiness("guide", ready(), { slugUse: { title: "Alerts", kind } });
    expect(items("taken")).toMatchObject([
      {
        severity: "error",
        message: 'Already used by "Alerts". You can keep writing, but pick another slug before you publish.',
      },
    ]);
    expect(items("draft")).toEqual([]);
    expect(items("moved")).toMatchObject([
      {
        severity: "warning",
        message: '"Alerts" used to live here. If you publish, its old links will open this post instead.',
      },
    ]);
  });

  it("blocks on what a draft stores but the site has no room for", () => {
    const long = "x".repeat(401);
    expect(errors(ready({ title: long, excerpt: long, summary: long, seoTitle: long, seoDescription: long }))).toEqual([
      "Shorten the title: 401 of 200 characters.",
      "Shorten the excerpt: 401 of 300 characters.",
      "Shorten the summary: 401 of 400 characters.",
      "Shorten the SEO title: 401 of 120 characters.",
      "Shorten the meta description: 401 of 300 characters.",
    ]);
    const section = { id: ID, title: long, anchor: null, body: emptyDoc() };
    const guide = ready({ sections: [section], prerequisites: ["OBS", long] });
    expect(publishReadiness("guide", guide).filter((item) => item.severity === "error")).toMatchObject([
      { message: "Shorten the section title: 401 of 200 characters.", place: { kind: "section", section: 0 } },
      {
        message: "Shorten prerequisite 2: 401 of 200 characters.",
        place: { kind: "field", field: "prerequisites", index: 1 },
      },
    ]);
    expect(errors(guide, "blog")).toEqual([]);
    expect(errors(ready({ sections: Array(51).fill({ ...section, title: "Step" }) }))).toEqual([
      "A guide can have up to 50 sections.",
    ]);
  });

  it("includes the accessibility checks", () => {
    const body = { type: "doc" as const, content: [{ type: "image", attrs: { alt: "" } }] };
    expect(errors(ready({ body }), "blog")).toContain(
      "This image needs alt text. Describe what it shows, or mark it as decorative.",
    );
  });

  it("only warns about nice-to-haves", () => {
    const items = publishReadiness("blog", ready({ summary: "", categoryIds: [], excerpt: "Too short." }));
    expect(canPublish(items)).toBe(true);
    expect(items.map((item) => item.severity)).toEqual(["warning", "warning", "warning"]);
  });
});

describe("publishReadiness for challenges", () => {
  const download = (attrs: Record<string, unknown> = {}): DocNode => ({
    type: CHALLENGE_BLOCKS.download,
    attrs: { releaseSlug: "random-letter-blocks", loader: "paper", minecraftVersion: "26.4.1", links: {}, ...attrs },
  });
  const commands: DocNode = {
    type: CHALLENGE_BLOCKS.commands,
    attrs: { commands: [{ command: "/challenge start", description: "Starts a round." }] },
  };
  const settings: DocNode = {
    type: CHALLENGE_BLOCKS.settings,
    attrs: { settings: [{ category: "round", name: "play-seconds", default: "60", description: "", config_key: "" }] },
  };
  const body = (...content: DocNode[]): Doc => ({ type: "doc", content });
  const complete = body(download(), commands, settings);
  const alt = { alt: "A player", decorative: false };
  const items = (doc: Doc) => publishReadiness("challenge", ready({ sections: [], body: doc }), { coverAlt: alt });

  it("passes a complete challenge", () => {
    expect(items(complete)).toEqual([]);
  });

  it("needs a download block with a release slug and Minecraft version", () => {
    const message = "Add a Download block with the release slug and Minecraft version.";
    expect(errors(ready({ body: body(commands, settings) }), "challenge", alt)).toEqual([message]);
    expect(errors(ready({ body: body(download({ minecraftVersion: "" }), commands, settings) }), "challenge", alt)).toEqual([
      message,
    ]);
    expect(errors(ready({ body: body(download({ releaseSlug: "Not A Slug" }), commands, settings) }), "challenge", alt)).toEqual([
      message,
    ]);
  });

  it("needs the cover and excerpt like a blog post", () => {
    expect(errors(ready({ body: complete, excerpt: "", coverAssetId: null }), "challenge")).toEqual([
      "Write an excerpt: it shows on cards, in search results and in link previews.",
      "Pick a cover image.",
    ]);
  });

  it("only warns without commands or settings blocks", () => {
    expect(items(body(download(), settings))).toMatchObject([
      { severity: "warning", message: "Add a Commands block, then import it from the README." },
    ]);
    expect(items(body(download()))).toMatchObject([
      { severity: "warning", message: "Add the Commands and Settings blocks, then import them from the README." },
    ]);
  });

  it("only warns when a block is still empty", () => {
    const empty = { type: CHALLENGE_BLOCKS.settings, attrs: { settings: [] } };
    expect(items(body(download(), commands, empty))).toMatchObject([
      {
        severity: "warning",
        message: "No commands or settings yet. Import them from the README.",
        place: { kind: "block", path: [2], node: CHALLENGE_BLOCKS.settings },
      },
    ]);
  });

  it("asks nothing challenge-specific of other types", () => {
    expect(publishReadiness("blog", ready({ sections: [] }), { coverAlt: alt })).toEqual([]);
  });
});

describe("places", () => {
  const text = (value: string): DocNode => ({ type: "paragraph", content: [{ type: "text", text: value }] });
  const section = (...content: DocNode[]) => ({ id: ID, title: "Install", anchor: null, body: { type: "doc" as const, content } });
  const placeOf = (code: CheckCode, items: ReadinessItem[]) => items.find((item) => item.code === code)?.place;

  it("every check has one, but for a lookup that failed", () => {
    const link = { type: "text", text: "this", marks: [{ type: "link", attrs: { href: "/blog/a" } }] };
    const wrong = ready({
      ...{ title: "", slug: "No", excerpt: "", summary: "", coverAssetId: null, canonicalUrl: "x", difficulty: null },
      ...{ authorIds: [], categoryIds: [], prerequisites: Array(21).fill("x".repeat(201)) },
      body: { type: "doc", content: [{ type: "image" }, { type: "heading", attrs: { level: 4 } }, text("Seamless — 🎮🔥!!")] },
      sections: [{ ...section({ type: "paragraph", content: [link] }), title: "" }],
    });
    const items = [
      ...publishReadiness("guide", wrong, { links: null }),
      ...publishReadiness("guide", wrong, { links: { "/blog/a": { state: "missing", path: "/blog/a" } } }),
      ...publishReadiness("challenge", wrong),
    ];
    expect(items.length).toBeGreaterThan(40);
    expect([...new Set(items.filter((item) => item.place === null).map((item) => item.code))]).toEqual(["links_unchecked"]);
  });

  it("points at a missing or half-filled download block", () => {
    const place = (content: DocNode[]) =>
      placeOf("download_missing", publishReadiness("challenge", ready({ body: { type: "doc", content } })));
    expect(place([text("Hi")])).toEqual({ kind: "field", field: "body" });
    const callout = { type: "callout", content: [{ type: CHALLENGE_BLOCKS.download }] };
    expect(place([text("Hi"), callout])).toEqual({ kind: "block", path: [1, 0], node: CHALLENGE_BLOCKS.download });
  });

  it("points at the first text with a tone problem, in a field or in the text", () => {
    const dash = (draft: Partial<ContentDraft>) => placeOf("tone_em_dash", publishReadiness("guide", ready(draft)));
    const list = { type: "bulletList", content: [{ type: "listItem", content: [text("Plain"), text("One — two")] }] };
    expect(dash({ sections: [section(text("Hi")), section(text("Hi"), list, text("—"))] })).toEqual({
      kind: "block",
      section: 1,
      path: [1, 0, 1],
      node: "paragraph",
    });
    expect(dash({ excerpt: "Long enough for the check of the excerpt — with a dash.", sections: [section(text("—"))] })).toEqual({
      kind: "field",
      field: "excerpt",
    });
    expect(dash({ sections: [{ ...section(), title: "One — two" }] })).toEqual({ kind: "section", section: 0 });
  });
});

test("a section is only named for what is in that section, not for a count over the page", () => {
  const place = { kind: "block" as const, section: 2, path: [0], node: "paragraph" };
  const item = { severity: "warning" as const, message: "", place };
  expect(itemSection({ ...item, code: "heading_empty" })).toBe(2);
  expect(itemSection({ ...item, code: "tone_em_dash" })).toBeUndefined();
  expect(itemSection({ ...item, code: "title_missing", place: { kind: "field", field: "title" } })).toBeUndefined();
});

describe("blockingProblems", () => {
  const problem = (item: Partial<ReadinessItem>): ReadinessItem => ({
    code: "too_long",
    severity: "error",
    message: "",
    place: null,
    ...item,
  });

  it("names the section once, and leaves the warnings out", () => {
    expect(
      blockingProblems([
        problem({ message: "Pick a cover image." }),
        problem({ message: "Section 2 needs a title.", place: { kind: "section", section: 1 } }),
        problem({ message: "An image needs alt text.", place: { kind: "block", section: 11, path: [0], node: "image" } }),
        problem({ severity: "warning", message: "Add a summary." }),
      ]),
    ).toEqual(["Pick a cover image.", "Section 2 needs a title.", "Section 12: An image needs alt text."]);
  });
});
