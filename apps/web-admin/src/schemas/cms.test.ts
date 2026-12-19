import { describe, expect, it } from "bun:test";
import { challengeLinkSchema, contentTypeSchema, minecraftVersionSchema, releaseSlugSchema } from "./cms";

const message = (result: { error?: { issues: { message: string }[] } }) => result.error?.issues[0]?.message;

describe("contentTypeSchema", () => {
  it("knows challenges", () => {
    expect(contentTypeSchema.parse("challenge")).toBe("challenge");
    expect(contentTypeSchema.safeParse("page").success).toBe(false);
  });
});

describe("download block field schemas", () => {
  it("accepts good values and blank, trimmed", () => {
    expect(releaseSlugSchema.parse(" random-letter-blocks ")).toBe("random-letter-blocks");
    expect(releaseSlugSchema.parse("")).toBe("");
    expect(minecraftVersionSchema.parse("26.4.1")).toBe("26.4.1");
    expect(challengeLinkSchema("hangar").parse("https://hangar.papermc.io/streamwizard/RandomLetterBlocks")).toBe(
      "https://hangar.papermc.io/streamwizard/RandomLetterBlocks",
    );
    expect(challengeLinkSchema("modrinth").parse(" ")).toBe("");
  });

  it("refuses each kind of bad value with a message the block can show", () => {
    expect(message(releaseSlugSchema.safeParse("Random Letter"))).toContain("lowercase letters");
    expect(message(minecraftVersionSchema.safeParse("latest"))).toBe("Use a Minecraft version like 26.4.1.");
    expect(message(challengeLinkSchema("modrinth").safeParse("https://evil.example/modrinth.com"))).toContain(
      "modrinth.com",
    );
    expect(message(challengeLinkSchema("hangar").safeParse("http://hangar.papermc.io/x"))).toContain("https");
  });
});
