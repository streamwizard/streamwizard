import { describe, expect, test } from "bun:test";
import { embedLength } from "discord.js";
import { cutFilledText, fitEmbed } from "./fit-text";

describe("cutFilledText", () => {
  test("leaves a text that fits as it is", () => {
    expect(cutFilledText("Hi <@123>", 9)).toBe("Hi <@123>");
  });

  test.each(["<@123456789012345678>", "<@&123456789012345678>", "<#123456789012345678>", "<a:party_parrot:123456789012345678>", "<t:1790000000:R>", "👨‍👩‍👧‍👦"])(
    "never cuts through %s",
    (piece) => {
      const text = `Hi ${piece} and more after it`;
      for (let max = 1; max < text.length; max++) {
        const cut = cutFilledText(text, max);
        expect(cut.length).toBeLessThanOrEqual(max);
        expect(cut).toEndWith("…");
        // The whole piece, or nothing of it.
        expect([max, text.startsWith(cut.slice(0, -1)), cut.includes(piece) || "Hi ".startsWith(cut.slice(0, -1))]).toEqual([max, true, true]);
      }
    },
  );

  test("a mention that is the whole start leaves nothing but the sign that something is missing", () => {
    expect(cutFilledText("<@123456789012345678> hi", 10)).toBe("…");
  });
});

describe("fitEmbed", () => {
  test("keeps an embed that fits exactly as it is", () => {
    const embed = { title: "Hello", description: "Hi", color: 1, fields: [{ name: "A", value: "B", inline: true }], footer: { text: "Mods", icon_url: "https://cdn.example/a.png" }, author: { name: "Us", icon_url: "https://cdn.example/b.png" } };
    expect(fitEmbed(embed)).toEqual(embed);
    expect(fitEmbed({ description: "Hi", color: 1 })).toEqual({ description: "Hi", color: 1 });
  });

  test("shortens each part to what Discord takes there, and the whole to what it takes together", () => {
    const long = "x".repeat(5000);
    const fitted = fitEmbed({ title: long, description: long, color: 1, fields: Array.from({ length: 25 }, () => ({ name: "Name", value: long, inline: false })), footer: { text: long } });
    expect(fitted.title!.length).toBeLessThanOrEqual(256);
    expect(fitted.footer!.text.length).toBeLessThanOrEqual(2048);
    for (const { name, value } of fitted.fields!) {
      expect(name).toBe("Name");
      expect(value.length).toBeLessThanOrEqual(1024);
    }
    expect(embedLength(fitted)).toBeLessThanOrEqual(6000);
    // Nothing is taken away that would have fitted.
    expect(embedLength(fitted)).toBeGreaterThan(5900);
  });
});
