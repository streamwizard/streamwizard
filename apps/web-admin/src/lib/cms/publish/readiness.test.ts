import { describe, expect, it } from "bun:test";
import { CHALLENGE_BLOCKS, type ContentType, type Doc, type DocNode } from "@repo/cms";
import { emptyDoc, type ContentDraft } from "@/lib/cms/draft";
import { canPublish, publishReadiness } from "@/lib/cms/publish/readiness";

const ID = "11111111-1111-4111-8111-111111111111";

function ready(overrides: Partial<ContentDraft> = {}): ContentDraft {
  return {
    title: "Set up OBS",
    slug: "set-up-obs",
    excerpt: "Everything you need to get OBS streaming to Twitch in fifteen minutes.",
    summary: "Install OBS, add a scene, connect Twitch.",
    coverAssetId: ID,
    body: emptyDoc(),
    seoTitle: "",
    seoDescription: "",
    ogAssetId: null,
    canonicalUrl: "",
    noindex: false,
    primaryCategoryId: null,
    isFeatured: false,
    pinnedRank: null,
    commentsEnabled: true,
    difficulty: "beginner",
    estimatedMinutes: 15,
    prerequisites: [],
    sections: [{ id: ID, title: "Install", anchor: null, body: emptyDoc() }],
    authorIds: [ID],
    categoryIds: [ID],
    tagIds: [],
    relatedIds: [],
    ...overrides,
  };
}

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

  it("says which table has no header row, so the list can offer to fix it", () => {
    const cell: DocNode = { type: "tableCell", content: [{ type: "paragraph" }] };
    const table: DocNode = { type: "table", content: [{ type: "tableRow", content: [cell] }] };
    const body: Doc = { ...emptyDoc(), content: [{ type: "paragraph" }, table] };
    const items = publishReadiness("guide", ready({ sections: [{ id: ID, title: "Install", anchor: null, body }] }));
    expect(items.filter((item) => item.headerlessTable)).toMatchObject([
      { severity: "warning", section: 0, headerlessTable: [1] },
    ]);
  });

  it("names untitled guide sections", () => {
    const items = publishReadiness("guide", ready({ sections: [{ id: ID, title: "", anchor: null, body: emptyDoc() }] }));
    expect(items).toContainEqual({ severity: "error", message: "Section 1 needs a title.", section: 0 });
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
    expect(publishReadiness("guide", guide).filter((item) => item.severity === "error")).toEqual([
      { severity: "error", message: "Shorten the section title: 401 of 200 characters.", section: 0 },
      { severity: "error", message: "Shorten prerequisite 2: 401 of 200 characters.", section: undefined },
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
    expect(items(body(download(), settings))).toEqual([
      { severity: "warning", message: "Add a Commands block, then import it from the README." },
    ]);
    expect(items(body(download()))).toEqual([
      { severity: "warning", message: "Add the Commands and Settings blocks, then import them from the README." },
    ]);
  });

  it("only warns when a block is still empty", () => {
    const empty = { type: CHALLENGE_BLOCKS.settings, attrs: { settings: [] } };
    expect(items(body(download(), commands, empty))).toEqual([
      { severity: "warning", message: "No commands or settings yet. Import them from the README." },
    ]);
  });

  it("asks nothing challenge-specific of other types", () => {
    expect(publishReadiness("blog", ready({ sections: [] }), { coverAlt: alt })).toEqual([]);
  });
});
