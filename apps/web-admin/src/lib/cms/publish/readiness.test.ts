import { describe, expect, it } from "bun:test";
import { EMPTY_CHALLENGE_FIELDS, type ContentType } from "@repo/cms";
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
    challenge: null,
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

  it("needs alt text on the cover when it is known", () => {
    expect(errors(ready(), "guide", null)).toContain("The cover image needs alt text.");
    expect(errors(ready(), "guide", { alt: "", decorative: false })).toContain("The cover image needs alt text.");
    expect(errors(ready(), "guide", { alt: "", decorative: true })).toEqual([]);
  });

  it("names untitled guide sections", () => {
    const items = publishReadiness("guide", ready({ sections: [{ id: ID, title: "", anchor: null, body: emptyDoc() }] }));
    expect(items).toContainEqual({ severity: "error", message: "Section 1 needs a title.", section: 0 });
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
  const challenge = {
    ...EMPTY_CHALLENGE_FIELDS,
    minecraft_version: "26.4.1",
    video: { provider: "youtube" as const, id: "dQw4w9WgXcQ" },
    gallery: [{ asset_id: ID }],
    commands: [{ command: "/challenge start", description: "Starts a round." }],
    settings: [{ category: "round", name: "play-seconds", default: "60", description: "", config_key: "" }],
  };
  const alt = { alt: "A player", decorative: false };

  it("passes a complete challenge", () => {
    expect(publishReadiness("challenge", ready({ sections: [], challenge }), { coverAlt: alt })).toEqual([]);
  });

  it("needs a Minecraft version and a usable release slug", () => {
    expect(errors(ready({ challenge: { ...challenge, minecraft_version: "" } }), "challenge", alt)).toEqual([
      "Add the Minecraft version it runs on, like 26.4.1.",
    ]);
    expect(errors(ready({ slug: "Not A Slug", challenge }), "challenge", alt)).toContain(
      "Set the release slug: the challenge's folder name in the repo.",
    );
    expect(errors(ready({ slug: "Not A Slug", challenge: { ...challenge, release_slug: "ok-slug" } }), "challenge", alt)).not.toContain(
      "Set the release slug: the challenge's folder name in the repo.",
    );
  });

  it("needs the cover and excerpt like a blog post", () => {
    expect(errors(ready({ challenge, excerpt: "", coverAssetId: null }), "challenge")).toEqual([
      "Write an excerpt: it shows on cards, in search results and in link previews.",
      "Pick a cover image.",
    ]);
  });

  it("only warns without a video or gallery", () => {
    const items = publishReadiness("challenge", ready({ sections: [], challenge: { ...challenge, video: null, gallery: [] } }), {
      coverAlt: alt,
    });
    expect(canPublish(items)).toBe(true);
    expect(items.map((item) => item.severity)).toEqual(["warning", "warning"]);
  });

  it("only warns without commands or settings", () => {
    const message = "No commands or settings yet. Import them from the README.";
    for (const missing of [{ commands: [] }, { settings: [] }]) {
      const items = publishReadiness("challenge", ready({ sections: [], challenge: { ...challenge, ...missing } }), {
        coverAlt: alt,
      });
      expect(items).toEqual([{ severity: "warning", message }]);
    }
  });
});
