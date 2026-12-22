import { describe, expect, it } from "bun:test";
import { CHALLENGE_BLOCKS, EMPTY_CHALLENGE_FIELDS, type Doc } from "@repo/cms";
import { LIMITS, canonicalProblem, changeSection, copyTitle, deriveDraft, draftSchema, emptyDoc, isPlaceholderSlug, placeholderSlug, slugAfterTitle, wholeNumber, type ContentDraft } from "./draft";

const CATEGORY = "11111111-1111-4111-8111-111111111111";

function doc(...content: Doc["content"]): Doc {
  return { type: "doc", content };
}
const heading = (level: number, text: string) => ({
  type: "heading",
  attrs: { level },
  content: [{ type: "text", text }],
});
const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

function draft(overrides: Partial<ContentDraft> = {}): ContentDraft {
  return {
    title: "  Set up OBS  ",
    slug: "set-up-obs",
    excerpt: "",
    summary: "Short answer",
    coverAssetId: null,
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
    prerequisites: [" A Twitch account ", ""],
    sections: [],
    authorIds: [],
    categoryIds: [],
    tagIds: [],
    relatedIds: [],
    ...overrides,
  };
}

describe("deriveDraft", () => {
  it("trims text and stores blanks as null", () => {
    const { fields } = deriveDraft("blog", draft());
    expect(fields.title).toBe("Set up OBS");
    expect(fields.excerpt).toBeNull();
    expect(fields.summary).toBe("Short answer");
  });

  it("drops guide fields from blog posts", () => {
    const { fields, sections } = deriveDraft(
      "blog",
      draft({ sections: [{ id: CATEGORY, title: "x", anchor: null, body: emptyDoc() }] }),
    );
    expect(fields).toMatchObject({ difficulty: null, estimated_minutes: null, prerequisites: [] });
    expect(sections).toBeNull();
  });

  it("keeps guide fields and cleans prerequisites", () => {
    expect(deriveDraft("guide", draft()).fields).toMatchObject({
      difficulty: "beginner",
      estimated_minutes: 15,
      prerequisites: [{ text: "A Twitch account" }],
    });
  });

  it("builds one table of contents across intro and sections, with unique anchors", () => {
    const derived = deriveDraft(
      "guide",
      draft({
        body: doc(heading(2, "Setup")),
        sections: [
          { id: CATEGORY, title: "Setup", anchor: null, body: doc(heading(3, "Windows")) },
          { id: "22222222-2222-4222-8222-222222222222", title: "", anchor: null, body: doc(paragraph("words here")) },
        ],
      }),
    );
    expect(derived.toc).toEqual([
      { level: 2, text: "Setup", anchor: "setup" },
      { level: 2, text: "Setup", anchor: "setup-2" },
      { level: 3, text: "Windows", anchor: "windows" },
      { level: 2, text: "", anchor: "section-2" },
    ]);
    expect(derived.sections?.map((section) => section.anchor)).toEqual(["setup-2", "section-2"]);
    expect(derived.sections?.[1]?.body_text).toBe("words here");
    expect(derived.fields.toc).toBe(derived.toc);
  });

  it("counts reading time over every section", () => {
    const words = Array.from({ length: 450 }, () => "word").join(" ");
    const derived = deriveDraft(
      "guide",
      draft({ sections: [{ id: CATEGORY, title: "A", anchor: null, body: doc(paragraph(words)) }] }),
    );
    expect(derived.words).toBe(450);
    expect(derived.fields).toMatchObject({ word_count: 450, reading_time_minutes: 2 });
  });

  it("cleans bodies and reports what it removed", () => {
    const derived = deriveDraft("blog", draft({ body: doc({ type: "iframe" }, paragraph("ok")) }));
    expect((derived.fields.body as Doc).content).toEqual([paragraph("ok")]);
    expect(derived.removed).toEqual([{ where: "body", issues: [expect.objectContaining({ code: "unknown_node" })] }]);
  });

  it("only keeps a primary category the post actually has", () => {
    expect(deriveDraft("blog", draft({ primaryCategoryId: CATEGORY })).fields.primary_category_id).toBeNull();
    expect(
      deriveDraft("blog", draft({ primaryCategoryId: CATEGORY, categoryIds: [CATEGORY] })).fields.primary_category_id,
    ).toBe(CATEGORY);
  });

  it("makes the first category primary when none is picked", () => {
    const other = "22222222-2222-4222-8222-222222222222";
    const primary = (over: Partial<ContentDraft>) => deriveDraft("blog", draft(over)).fields.primary_category_id;
    expect(primary({ categoryIds: [CATEGORY] })).toBe(CATEGORY);
    expect(primary({ categoryIds: [other, CATEGORY] })).toBe(other);
    // The picked one stays, and gives way once it is taken off the post.
    expect(primary({ categoryIds: [other, CATEGORY], primaryCategoryId: CATEGORY })).toBe(CATEGORY);
    expect(primary({ categoryIds: [other], primaryCategoryId: CATEGORY })).toBe(other);
  });
});

describe("deriveDraft for challenges", () => {
  const download = {
    type: CHALLENGE_BLOCKS.download,
    attrs: {
      releaseSlug: "random-letter-blocks",
      loader: "fabric",
      minecraftVersion: " 26.4.1 ",
      links: { modrinth: "https://modrinth.com/mod/x", hangar: "https://evil.example/x" },
    },
  };
  const commands = {
    type: CHALLENGE_BLOCKS.commands,
    attrs: { commands: [{ command: "/challenge start", description: "Starts a round." }] },
  };

  it("derives the challenge fields from the body's blocks", () => {
    expect(deriveDraft("challenge", draft({ body: doc(paragraph("Intro"), download, commands) })).fields.challenge).toEqual({
      ...EMPTY_CHALLENGE_FIELDS,
      release_slug: "random-letter-blocks",
      loader: "fabric",
      minecraft_version: "26.4.1",
      links: { modrinth: "https://modrinth.com/mod/x" },
      commands: commands.attrs.commands,
    });
  });

  it("sends empty fields for a challenge without blocks (the column is required)", () => {
    expect(deriveDraft("challenge", draft()).fields.challenge).toEqual(EMPTY_CHALLENGE_FIELDS);
  });

  it("never sends challenge fields for other types", () => {
    expect(deriveDraft("blog", draft({ body: doc(download) })).fields).not.toHaveProperty("challenge");
    expect(deriveDraft("guide", draft({ body: doc(download) })).fields).not.toHaveProperty("challenge");
  });
});

describe("changeSection", () => {
  it("keeps a new title and a new text that come in one go", () => {
    // Find and replace changes the title first; the section's own editor
    // reports its text right after, without having seen the new title.
    const sections = [
      { id: "a", title: "Old title", anchor: "old-title", body: doc(paragraph("Old text")) },
      { id: "b", title: "Other", anchor: null, body: emptyDoc() },
    ];
    const renamed = changeSection(sections, "a", { title: "New title" });
    const changed = changeSection(renamed, "a", { body: doc(paragraph("New text")) });
    expect(changed).toEqual([
      { id: "a", title: "New title", anchor: "old-title", body: doc(paragraph("New text")) },
      sections[1]!,
    ]);
  });
});

describe("draftSchema", () => {
  it("accepts a normal draft", () => {
    expect(draftSchema.safeParse(draft()).success).toBe(true);
  });

  it("refuses ids that aren't uuids and oversized text", () => {
    expect(draftSchema.safeParse(draft({ authorIds: ["nope"] })).success).toBe(false);
    expect(draftSchema.safeParse(draft({ title: "x".repeat(10_001) })).success).toBe(false);
  });

  it("accepts what still has to be fixed before publishing", () => {
    const long = "x".repeat(500);
    for (const unfinished of [
      { slug: "hello-" },
      { slug: "" },
      { slug: long },
      { canonicalUrl: "htt" },
      { title: long, excerpt: long, summary: long, seoTitle: long, seoDescription: long },
      { prerequisites: Array.from({ length: 21 }, () => long) },
      { sections: Array.from({ length: 51 }, () => ({ id: CATEGORY, title: long, anchor: null, body: emptyDoc() })) },
    ])
      expect(draftSchema.safeParse(draft(unfinished)).success).toBe(true);
  });

  it("drops the challenge fields a draft parked before the blocks still carries", () => {
    const parsed = draftSchema.safeParse({ ...draft(), challenge: { ...EMPTY_CHALLENGE_FIELDS, video: null, gallery: [] } });
    expect(parsed.success).toBe(true);
    expect(parsed.data).not.toHaveProperty("challenge");
  });
});

describe("canonicalProblem", () => {
  it("allows blank and https", () => {
    expect(canonicalProblem("")).toBeNull();
    expect(canonicalProblem("https://docs.streamwizard.org/widgets")).toBeNull();
  });

  it("refuses http and junk", () => {
    expect(canonicalProblem("http://example.com")).toContain("https://");
    // The database compares the text itself, so this has to as well.
    expect(canonicalProblem("HTTPS://example.com")).toContain("https://");
    expect(canonicalProblem("not a url")).toContain("isn't a full URL");
  });
});

describe("wholeNumber", () => {
  it("keeps a typed number inside what a post can hold", () => {
    expect(wholeNumber("", 999)).toBeNull();
    expect(wholeNumber("12", 999)).toBe(12);
    expect(wholeNumber("0", 999)).toBe(1);
    expect(wholeNumber("1000", 999)).toBe(999);
  });
});

describe("copyTitle", () => {
  it("says it is a copy", () => {
    expect(copyTitle(" Release 4.2 ")).toBe("Release 4.2 (copy)");
    expect(copyTitle("Release 4.2 (copy)")).toBe("Release 4.2 (copy) (copy)");
  });

  it("leaves a post without a title without one", () => {
    expect(copyTitle("  ")).toBe("");
  });

  it("keeps a long title within the limit, without half an emoji or a double space", () => {
    expect(copyTitle("x".repeat(LIMITS.title))).toBe(`${"x".repeat(193)} (copy)`);
    expect(copyTitle("x".repeat(9000))).toHaveLength(LIMITS.title);
    expect(copyTitle(`${"x".repeat(192)}😀😀`)).toBe(`${"x".repeat(192)} (copy)`);
    expect(copyTitle(`${"x".repeat(192)} and more`)).toBe(`${"x".repeat(192)} (copy)`);
  });
});

describe("placeholderSlug", () => {
  it("is recognised as one, and gives way to the title", () => {
    const slug = placeholderSlug();
    expect(isPlaceholderSlug(slug)).toBe(true);
    expect(slugAfterTitle({ title: "Release 4.2 (copy)", slug }, "Release 4.3", false)).toBe("release-4-3");
  });
});

describe("slugAfterTitle", () => {
  it("follows the title until it is set by hand", () => {
    expect(slugAfterTitle({ title: "", slug: "untitled-1a2b3c4d" }, "Set up OBS", false)).toBe("set-up-obs");
    expect(slugAfterTitle({ title: "Set up OBS", slug: "set-up-obs" }, "Set up OBS 31", false)).toBe("set-up-obs-31");
    expect(slugAfterTitle({ title: "Set up OBS", slug: "obs-guide" }, "Set up OBS 31", false)).toBe("obs-guide");
  });

  it("stays put once the post has been on the site", () => {
    expect(slugAfterTitle({ title: "Set up OBS", slug: "set-up-obs" }, "Set up OBS 31", true)).toBe("set-up-obs");
  });
});
