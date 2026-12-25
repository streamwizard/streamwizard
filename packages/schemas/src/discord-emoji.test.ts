import { expect, test } from "bun:test";
import { discordEmojiSchema, emojiForDisplay } from "./discord-emoji";

test("an emoji is one emoji: Discord refuses a message over anything else", () => {
  for (const emoji of ["🎫", "☁️", "🇳🇱", "👍🏽", "👨‍👩‍👧", "🏴󠁧󠁢󠁳󠁣󠁴󠁿", "1️⃣", "❓", "<:wave:500000000000000001>", "<a:wave:500000000000000001>"]) {
    expect([emoji, discordEmojiSchema.safeParse(emoji).data]).toEqual([emoji, emoji]);
  }
  for (const text of ["hi", "🎫🎫", "1", "#", "→", "a\u20e3", "👍\u0301", "👍\u200d", ":ticket:", "<:wave:1>"]) {
    expect([text, discordEmojiSchema.safeParse(text).success]).toEqual([text, false]);
  }
});

test("nothing picked is no emoji", () => {
  for (const none of ["", " "]) expect(discordEmojiSchema.parse(none)).toBeNull();
  expect(discordEmojiSchema.parse(" 🎫 ")).toBe("🎫");
});

test("a server's emoji shows as its name", () => {
  expect(emojiForDisplay("<a:wave:500000000000000001>")).toBe(":wave:");
  expect(emojiForDisplay("🎫")).toBe("🎫");
  expect(emojiForDisplay("")).toBeNull();
  expect(emojiForDisplay(null)).toBeNull();
});
