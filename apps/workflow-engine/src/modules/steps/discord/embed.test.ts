import { describe, expect, test } from "bun:test";
import { DiscordEmbedSchema } from "@repo/workflows/catalog/discord";
import { buildEmbed } from "./embed";

const fill = (template: string, max: number) => template.replace("{{ event.from.name }}", "Raider").slice(0, max);
const now = new Date("2026-12-17T20:00:00Z");
const embed = (over: Record<string, unknown>) => DiscordEmbedSchema.parse(over);

describe("Discord embeds", () => {
  test("filled in, with color, link, images and fields, posted time when asked", () => {
    const built = buildEmbed(
      embed({
        title: "{{ event.from.name }} is here",
        url: "https://twitch.tv/raider",
        description: "Go say hi",
        color: "#5865F2",
        thumbnailUrl: "https://cdn.example/t.png",
        fields: [{ name: "Viewers", value: "42", inline: true }],
        timestamp: true,
      }),
      fill,
      now,
    );
    expect(built).toEqual({
      title: "Raider is here",
      url: "https://twitch.tv/raider",
      description: "Go say hi",
      color: 0x5865f2,
      thumbnail: { url: "https://cdn.example/t.png" },
      fields: [{ name: "Viewers", value: "42", inline: true }],
      timestamp: "2026-12-17T20:00:00.000Z",
    });
  });

  test("non-https links are dropped, cut to Discord's limits, and an empty embed is nothing", () => {
    const built = buildEmbed(embed({ title: "x".repeat(300), imageUrl: "http://insecure.example/a.png", fields: [{ name: "", value: "" }] }), fill, now);
    expect(built?.title).toHaveLength(256);
    expect(built?.image).toBeUndefined();
    expect(built?.fields).toBeUndefined();
    expect(buildEmbed(embed({}), fill, now)).toBeNull();
  });

  test.each([
    ["a picture", { imageUrl: "https://cdn.example/a.png" }, { image: { url: "https://cdn.example/a.png" } }],
    ["a small picture", { thumbnailUrl: "https://cdn.example/t.png" }, { thumbnail: { url: "https://cdn.example/t.png" } }],
    ["fields", { fields: [{ name: "Viewers", value: "42" }] }, { fields: [{ name: "Viewers", value: "42", inline: false }] }],
    ["an author", { authorName: "Ann" }, { author: { name: "Ann" } }],
    ["a footer", { footer: "Bye" }, { footer: { text: "Bye" } }],
  ])("one with only %s is posted", (_what, config, shown) => {
    expect(buildEmbed(embed(config), fill, now)).toMatchObject(shown);
  });

  test("the description gives way when the whole embed would pass 6000 characters", () => {
    const built = buildEmbed(embed({ description: "d".repeat(4000), fields: Array.from({ length: 3 }, () => ({ name: "n", value: "v".repeat(1000) })) }), fill, now);
    const total = (built?.description?.length ?? 0) + (built?.fields ?? []).reduce((n, f) => n + f.name.length + f.value.length, 0);
    expect(total).toBeLessThanOrEqual(6000);
  });

  test("fields that don't fit anymore are left out, so Discord takes the rest", () => {
    const fields = Array.from({ length: 10 }, (_, i) => ({ name: `n${i}`, value: "v".repeat(1000) }));
    const built = buildEmbed(embed({ title: "Results", description: "d", fields }), fill, now);
    expect(built?.fields?.map((f) => f.name)).toEqual(["n0", "n1", "n2", "n3", "n4"]);
    expect(built?.description).toBe("d");
  });
});
