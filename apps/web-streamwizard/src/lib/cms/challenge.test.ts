import { describe, expect, it } from "bun:test";
import type { ChallengeRelease } from "@/lib/minecraft/releases";
import { challengeAssetIds, formatBytes, paragraphs, toChallengeSummary, toChallengeView } from "./challenge";
import { challengeSchema } from "./challenge-schema";
import type { PublishedRow } from "./published";

const SHOT = "11111111-1111-4111-8111-111111111111";
const DECORATIVE = "22222222-2222-4222-8222-222222222222";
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
  video: null,
  gallery: [{ asset_id: DECORATIVE }, { asset_id: SHOT }],
  install_notes: "",
};

const ASSETS = new Map([
  [SHOT, { key: "cms/shot.png", width: 1600, height: 900, alt: "A tower", decorative: false }],
  [DECORATIVE, { key: "cms/deco.png", width: null, height: null, alt: "Ignored", decorative: true }],
]);

describe("toChallengeView", () => {
  it("keeps valid platform links in a fixed order and drops the rest", () => {
    const view = toChallengeView(FIELDS, ASSETS, imageUrl);
    expect(view?.links.map((link) => link.label)).toEqual(["Modrinth", "CurseForge"]);
  });

  it("keeps the gallery order and gives decorative images empty alt text", () => {
    const view = toChallengeView(FIELDS, ASSETS, imageUrl);
    expect(view?.gallery).toEqual([
      { src: "https://cdn.example/cms/deco.png", width: null, height: null, alt: "" },
      { src: "https://cdn.example/cms/shot.png", width: 1600, height: 900, alt: "A tower" },
    ]);
  });

  it("reads preview assets, which have no alt text", () => {
    const view = toChallengeView(FIELDS, new Map([[SHOT, { key: "cms/shot.png", width: 1, height: 1 }]]), imageUrl);
    expect(view?.gallery).toEqual([{ src: "https://cdn.example/cms/shot.png", width: 1, height: 1, alt: "" }]);
  });

  it("keeps the README's commands and groups its settings by category", () => {
    const view = toChallengeView(
      {
        ...FIELDS,
        commands: [
          { command: "/challenge start", description: "Start the challenge" },
          { command: "/challenge skip [letter]", description: "Show the letter now" },
        ],
        settings: [
          { category: "round", name: "play-seconds", default: "60", description: "Free play", config_key: "play-seconds" },
          { category: "area", name: "below", default: "-1", description: "`-1` = all", config_key: "area.below" },
          { category: "round", name: "countdown", default: "10,3,2,1", description: "Warnings", config_key: "" },
        ],
      },
      ASSETS,
      imageUrl,
    );
    expect(view?.commands.map((command) => command.command)).toEqual(["/challenge start", "/challenge skip [letter]"]);
    expect(view?.settings.map((group) => [group.category, group.settings.map((setting) => setting.name)])).toEqual([
      ["round", ["play-seconds", "countdown"]],
      ["area", ["below"]],
    ]);
    expect(view?.settings[1]!.settings[0]).toEqual({
      category: "area",
      name: "below",
      default: "-1",
      description: "`-1` = all",
      config_key: "area.below",
    });
  });

  it("has no commands or settings when the README had none", () => {
    const view = toChallengeView(FIELDS, ASSETS, imageUrl);
    expect(view?.commands).toEqual([]);
    expect(view?.settings).toEqual([]);
  });

  it("is null for anything that isn't an object", () => {
    expect(toChallengeView(null, ASSETS, imageUrl)).toBeNull();
    expect(toChallengeSummary("paper")).toBeNull();
  });
});

describe("paragraphs", () => {
  it("splits on blank lines and keeps single line breaks", () => {
    expect(paragraphs("One\nstill one\n\n  \nTwo\r\n\r\nThree  ")).toEqual(["One\nstill one", "Two", "Three"]);
    expect(paragraphs("   ")).toEqual([]);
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

describe("challengeAssetIds", () => {
  it("lists the gallery's asset ids", () => {
    expect(challengeAssetIds(FIELDS)).toEqual([DECORATIVE, SHOT]);
    expect(challengeAssetIds(undefined)).toEqual([]);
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
  const view = toChallengeView({ ...FIELDS, loader: "paper" }, ASSETS, imageUrl)!;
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
