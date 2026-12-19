import { describe, expect, it } from "bun:test";
import type { ChallengeRelease } from "@/lib/minecraft/releases";
import { formatBytes, toChallengeSummary, toChallengeView } from "./challenge";
import { challengeSchema } from "./challenge-schema";
import type { PublishedRow } from "./published";

const imageUrl = (key: string) => `https://cdn.example/${key}`;
const absoluteUrl = (path: string) => new URL(path, "https://streamwizard.org").toString();

const FIELDS = {
  release_slug: "random-letter-blocks",
  loader: "fabric",
  minecraft_version: "26.4.1",
  links: {
    curseforge: "https://www.curseforge.com/minecraft/mc-mods/x",
    modrinth: "https://modrinth.com/mod/x",
    hangar: "https://evil.example/x",
  },
};

const NO_BLOCKS = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Rules" }] }] };

const withDownload = (attrs: Record<string, unknown>) => ({
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Rules" }] },
    { type: "challengeDownload", attrs },
  ],
});

describe("toChallengeView", () => {
  it("keeps valid platform links in a fixed order and drops the rest", () => {
    const view = toChallengeView(FIELDS, NO_BLOCKS);
    expect(view?.links.map((link) => link.label)).toEqual(["Modrinth", "CurseForge"]);
  });

  it("reads the body's download block before the stored column", () => {
    const body = withDownload({
      releaseSlug: "sky-only",
      loader: "paper",
      minecraftVersion: "26.5",
      links: { hangar: "https://hangar.papermc.io/streamwizard/SkyOnly" },
    });
    expect(toChallengeView(FIELDS, body)).toEqual({
      releaseSlug: "sky-only",
      loader: "paper",
      minecraftVersion: "26.5",
      links: [{ kind: "hangar", label: "Hangar", url: "https://hangar.papermc.io/streamwizard/SkyOnly" }],
    });
  });

  it("falls back to the column when the body has no download block", () => {
    expect(toChallengeView(FIELDS, NO_BLOCKS)).toMatchObject({
      releaseSlug: "random-letter-blocks",
      loader: "fabric",
      minecraftVersion: "26.4.1",
    });
  });

  it("is null for anything that isn't an object", () => {
    expect(toChallengeView(null, NO_BLOCKS)).toBeNull();
    expect(toChallengeSummary("paper")).toBeNull();
  });
});

describe("formatBytes", () => {
  it("rounds to what a person reads", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(48_300)).toBe("47 KB");
    expect(formatBytes(2_621_440)).toBe("2.5 MB");
    expect(formatBytes(-1)).toBe("");
  });
});

describe("challengeSchema", () => {
  const row = {
    content_id: "77777777-7777-4777-8777-777777777777",
    type: "challenge",
    slug: "random-letter-blocks",
    title: "Minecraft, but every block is a letter",
    excerpt: "Every block you mine drops a random letter.",
    summary: null,
    cover: null,
    og_image: null,
    assets: {},
    seo_title: null,
    seo_description: null,
    canonical_url: null,
    noindex: false,
    first_published_at: "2026-12-01T10:00:00.000Z",
    content_updated_at: "2026-12-02T10:00:00.000Z",
  } as unknown as PublishedRow;
  const view = toChallengeView({ ...FIELDS, loader: "paper" }, NO_BLOCKS)!;
  const release: ChallengeRelease = {
    version: "1.2.0",
    tag: "random-letter-blocks/v1.2.0",
    prerelease: false,
    publishedAt: "2026-12-10T10:00:00Z",
    htmlUrl: "https://github.com/streamwizard/minecraft-challenges/releases/tag/x",
    jar: { name: "random-letter-blocks-1.2.0.jar", url: "https://github.com/x.jar", size: 48_000 },
  };

  it("describes a free game app, with the version and download once released", () => {
    const schema = challengeSchema(row, view, release, { absoluteUrl, imageUrl });
    expect(schema).toMatchObject({
      "@type": "SoftwareApplication",
      "@id": "https://streamwizard.org/minecraft-challenges/random-letter-blocks#software",
      name: "Minecraft, but every block is a letter",
      description: "Every block you mine drops a random letter.",
      applicationCategory: "GameApplication",
      applicationSubCategory: "Paper plugin for Minecraft 26.4.1",
      softwareVersion: "1.2.0",
      downloadUrl: "https://github.com/x.jar",
      isAccessibleForFree: true,
      offers: { "@type": "Offer", price: "0" },
      sameAs: ["https://modrinth.com/mod/x", "https://www.curseforge.com/minecraft/mc-mods/x"],
    });
    expect(schema.operatingSystem).toContain("Paper");
  });

  it("leaves the version and download out before the first release", () => {
    const schema = challengeSchema(row, view, null, { absoluteUrl, imageUrl });
    expect(schema.softwareVersion).toBeUndefined();
    expect(schema.downloadUrl).toBeUndefined();
    expect(schema.isAccessibleForFree).toBe(true);
  });
});
