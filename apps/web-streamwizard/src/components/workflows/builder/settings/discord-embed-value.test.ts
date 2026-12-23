import { describe, expect, test } from "bun:test";
import { DiscordEmbedSchema } from "@repo/workflows/catalog/discord";
import { embedTextIssue, fieldTextIssue, readEmbed } from "./discord-embed-value";

describe("a stored embed in the form", () => {
  test("texts stay exactly as typed, spaces included", () => {
    const embed = readEmbed({ title: "Hello ", footer: " by me", fields: [{ name: "Score ", value: "1 ", inline: true }] });
    expect(embed).toMatchObject({ title: "Hello ", footer: " by me", fields: [{ name: "Score ", value: "1 ", inline: true }] });
  });

  test("a too long text keeps itself and all the others", () => {
    const title = "x".repeat(1025);
    const stored = { title, description: "keep me", color: "#112233", timestamp: true, fields: [{ name: "a", value: "y".repeat(5000), inline: false }] };
    expect(readEmbed(stored)).toMatchObject(stored);
  });

  test("a part that can't be read falls back on its own", () => {
    expect(readEmbed({ title: "keep me", color: "red", fields: [null, { name: "a" }], footer: 3 })).toEqual({
      ...DiscordEmbedSchema.parse({}),
      title: "keep me",
      fields: [
        { name: "", value: "", inline: false },
        { name: "a", value: "", inline: false },
      ],
    });
  });

  test("no embed stays no embed, and a new one is the schema's empty one", () => {
    expect(readEmbed(null)).toBeNull();
    expect(readEmbed(undefined)).toBeNull();
    expect(readEmbed({})).toEqual(DiscordEmbedSchema.parse({}));
  });
});

test("a text the save would refuse gets a message with its length and the most it can be", () => {
  expect(embedTextIssue("title", "x".repeat(1024))).toBeNull();
  // The save trims, so spaces around it don't count.
  expect(embedTextIssue("title", `${"x".repeat(1024)}  `)).toBeNull();
  expect(embedTextIssue("title", "x".repeat(1025))).toBe("Too long: 1,025 characters. Keep it to 1,024 or the workflow stays off.");
  expect(embedTextIssue("description", "x".repeat(1025))).toBeNull();
  expect(fieldTextIssue("name", "x".repeat(1025))).toContain("1,024");
  expect(fieldTextIssue("value", "x".repeat(4097))).toContain("4,096");
});
