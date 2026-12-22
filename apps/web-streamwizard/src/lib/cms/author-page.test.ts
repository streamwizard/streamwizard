import { describe, expect, it } from "bun:test";
import { authorDescription, authorPageSchema, findAuthor, type AuthorWithPage } from "./author-page";
import type { PublicTaxonomy } from "./published";

const urls = {
  absoluteUrl: (path: string) => `https://streamwizard.org${path}`,
  imageUrl: (key: string) => `https://cdn.example/${key}`,
};
const sam = (fields: Partial<AuthorWithPage> = {}): AuthorWithPage => ({
  ...{ id: "sam", slug: "sam", name: "Sam", roleTitle: null, avatarKey: null, profile: { bio: null, links: [] } },
  ...fields,
});

describe("findAuthor", () => {
  it("finds the author who has the address now, not the deleted one who had it", () => {
    const deleted = { ...sam({ id: "old", name: "Old Sam" }), profile: undefined };
    const authors: PublicTaxonomy["authors"] = { old: deleted, sam: sam() };
    expect(findAuthor({ authors, categories: {}, tags: {} }, "sam")?.id).toBe("sam");
    expect(findAuthor({ authors: { old: deleted }, categories: {}, tags: {} }, "sam")).toBeNull();
  });
});

describe("authorDescription", () => {
  it("is the bio, or what the page has when there is none", () => {
    expect(authorDescription(sam({ profile: { bio: " Streams. ", links: [] } }))).toBe("Streams.");
    expect(authorDescription(sam({ profile: { bio: "  ", links: [] } }))).toBe("Posts and guides Sam wrote for StreamWizard.");
  });
});

describe("authorPageSchema", () => {
  it("is a profile page about the person, with only what the author has", () => {
    const profile = { bio: "Streams.", links: [{ key: "x" as const, label: "X", url: "https://x.com/sam" }] };
    expect(authorPageSchema(sam({ roleTitle: "Editor", avatarKey: "cms/sam.png", profile }), urls)).toMatchObject({
      "@type": "ProfilePage",
      url: "https://streamwizard.org/authors/sam",
      mainEntity: {
        "@type": "Person",
        "@id": "https://streamwizard.org/authors/sam#person",
        name: "Sam",
        jobTitle: "Editor",
        description: "Streams.",
        image: "https://cdn.example/cms/sam.png",
        sameAs: ["https://x.com/sam"],
      },
    });
    expect(Object.keys(authorPageSchema(sam(), urls).mainEntity as object)).toEqual(["@type", "@id", "url", "name"]);
  });
});
