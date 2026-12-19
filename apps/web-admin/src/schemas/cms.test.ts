import { describe, expect, it } from "bun:test";
import { EMPTY_CHALLENGE_FIELDS } from "@repo/cms";
import { challengeFieldsSchema, contentTypeSchema } from "./cms";

const ASSET = "11111111-1111-4111-8111-111111111111";

const valid = {
  release_slug: "random-letter-blocks",
  loader: "paper",
  minecraft_version: "26.4.1",
  links: {
    modrinth: "https://modrinth.com/plugin/random-letter-blocks",
    hangar: "https://hangar.papermc.io/streamwizard/RandomLetterBlocks",
  },
  video: { provider: "youtube", id: "dQw4w9WgXcQ" },
  gallery: [{ asset_id: ASSET }],
  install_notes: "Needs Paper 26.4.1.",
  commands: [{ command: "/challenge skip [letter]", description: "Skips to the next letter, or to `letter`." }],
  settings: [
    {
      category: "round",
      name: "play-seconds",
      default: "60",
      description: "How long a round lasts.",
      config_key: "round.play-seconds",
    },
  ],
};

const message = (input: unknown) => challengeFieldsSchema.safeParse(input).error?.issues[0]?.message;

describe("contentTypeSchema", () => {
  it("knows challenges", () => {
    expect(contentTypeSchema.parse("challenge")).toBe("challenge");
    expect(contentTypeSchema.safeParse("page").success).toBe(false);
  });
});

describe("challengeFieldsSchema", () => {
  it("accepts complete and empty fields", () => {
    expect(challengeFieldsSchema.parse(valid)).toEqual(valid as never);
    expect(challengeFieldsSchema.parse(EMPTY_CHALLENGE_FIELDS)).toEqual({ ...EMPTY_CHALLENGE_FIELDS, video: null });
  });

  it("drops empty links and unknown keys", () => {
    const parsed = challengeFieldsSchema.parse({ ...valid, links: { modrinth: "", curseforge: " " }, extra: 1 });
    expect(parsed.links).toEqual({});
    expect(parsed).not.toHaveProperty("extra");
  });

  it("refuses each kind of bad field with a message the editor can show", () => {
    expect(message({ ...valid, release_slug: "Random Letter" })).toContain("lowercase letters");
    expect(message({ ...valid, loader: "forge" })).toBe("Pick Paper plugin or Fabric mod.");
    expect(message({ ...valid, minecraft_version: "latest" })).toBe("Use a Minecraft version like 26.4.1.");
    expect(message({ ...valid, links: { modrinth: "https://evil.example/modrinth.com" } })).toContain("modrinth.com");
    expect(message({ ...valid, links: { hangar: "http://hangar.papermc.io/x" } })).toContain("https");
    expect(message({ ...valid, video: { provider: "twitch_clip", id: "abc" } })).toBe("Only YouTube videos work here.");
    expect(message({ ...valid, gallery: [{ asset_id: "nope" }] })).toBeDefined();
    expect(message({ ...valid, gallery: [{ asset_id: ASSET }, { asset_id: ASSET }] })).toBe(
      "An image can only be in the gallery once.",
    );
    expect(message({ ...valid, install_notes: "x".repeat(1001) })).toBe("Install notes fit 1000 characters.");
  });

  it("caps the gallery at 12 images", () => {
    const gallery = Array.from({ length: 13 }, (_, index) => ({
      asset_id: `11111111-1111-4111-8111-${String(index).padStart(12, "0")}`,
    }));
    expect(message({ ...valid, gallery })).toBe("The gallery holds up to 12 images.");
  });

  it("reads a draft from before commands and settings as empty lists", () => {
    const old: Partial<typeof valid> = { ...valid };
    delete old.commands;
    delete old.settings;
    expect(challengeFieldsSchema.parse(old)).toMatchObject({ commands: [], settings: [] });
  });

  it("refuses commands and settings past the limits", () => {
    const command = valid.commands[0]!;
    const setting = valid.settings[0]!;
    expect(message({ ...valid, commands: Array.from({ length: 41 }, () => command) })).toBe(
      "A challenge lists up to 40 commands.",
    );
    expect(message({ ...valid, settings: Array.from({ length: 121 }, () => setting) })).toBe(
      "A challenge lists up to 120 settings.",
    );
    expect(message({ ...valid, commands: [{ ...command, command: "challenge start" }] })).toBe(
      "Commands start with a slash, like /challenge start.",
    );
    expect(message({ ...valid, commands: [{ ...command, description: "x".repeat(401) }] })).toBe(
      "Keep descriptions under 400 characters.",
    );
    expect(message({ ...valid, settings: [{ ...setting, name: "x".repeat(121) }] })).toBe(
      "Keep setting names under 120 characters.",
    );
    expect(message({ ...valid, settings: [{ ...setting, category: " " }] })).toBe(
      "Every setting needs a group, like round.",
    );
  });

  it("refuses a missing field", () => {
    const missing: Partial<typeof valid> = { ...valid };
    delete missing.loader;
    expect(challengeFieldsSchema.safeParse(missing).success).toBe(false);
  });
});
