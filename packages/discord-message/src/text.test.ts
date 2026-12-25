import { describe, expect, test } from "bun:test";
import { cutText, escapeMarkdown, formatLength, oneLine, pictureUrl } from "./text";

describe("cutText", () => {
  test("leaves text that fits alone, and counts the … when it doesn't", () => {
    expect(cutText("12345", 5)).toBe("12345");
    expect(cutText("123456", 5)).toBe("1234…");
    expect(cutText("1234 56789", 6)).toBe("1234…");
    expect(cutText("abc", 0)).toBe("");
  });

  test.each([
    ["a surrogate pair", "ab😀cd"],
    ["a family", "ab👨‍👩‍👧‍👦cd"],
    ["a flag", "ab🇳🇱cd"],
    ["a skin tone", "ab👋🏽cd"],
    ["a combining accent", "abe\u0301cd"],
  ])("never cuts through %s", (_name, text) => {
    const whole = new Set(["…", "ab…", "a…", ...prefixes(text)]);
    for (let max = 1; max < text.length; max++) {
      const cut = cutText(text, max);
      expect(cut.length).toBeLessThanOrEqual(max);
      expect(whole.has(cut)).toBe(true);
      expect(cut).not.toMatch(/\p{Cs}/u);
    }
  });

  test("doesn't leave half an escape behind", () => {
    expect(cutText("ab\\*cd", 4)).toBe("ab…");
    expect(cutText("a\\\\bcd", 4)).toBe("a\\\\…");
  });
});

/** Every cut that keeps whole characters, by hand: "ab", the special one, "c". */
function prefixes(text: string): string[] {
  const special = text.slice(2, -2);
  return [`ab${special}…`, `ab${special}c…`];
}

describe("oneLine", () => {
  test("shows markdown as typed, on one line", () => {
    expect(oneLine("  **Big**\n_run_ [x](https://a.b)  ", 100)).toBe("\\*\\*Big\\*\\* \\_run\\_ \\[x\\](https://a.b)");
    expect(oneLine("# not a heading", 100)).toBe("\\# not a heading");
    expect(escapeMarkdown("- a\n> b")).toBe("\\- a\n\\> b");
  });

  test("has no control characters, which nobody sees and Discord may take out", () => {
    expect(oneLine("disc\u0001ord.gg/koala\u0000 \u009fnow\u007f", 100)).toBe("disc ord.gg/koala now");
  });

  test("a web address keeps working: Discord takes a backslash in it as part of the address", () => {
    expect(oneLine("_new_ https://youtu.be/Ab_c*d_e now_", 100)).toBe("\\_new\\_ https://youtu.be/Ab_c*d_e now\\_");
  });

  test("a web address can't end the link it stands in", () => {
    expect(escapeMarkdown("https://a.b](https://evil.example) ||x||")).toBe("https://a.b\\](https://evil.example) \\|\\|x\\|\\|");
  });

  test.each(["discord.gg/koala", "Discord.GG/koala", "discord.com/invite/koala", "discordapp.com/invite/koala", "www.discord.gg/koala", "discord.gift/abc", "discord.new/abc"])(
    "%s stays text instead of becoming a card",
    (address) => {
      const line = oneLine(`join (${address})`, 100);
      expect(line).not.toContain(address);
      expect(line.replaceAll("\u200b", "")).toBe(`join (${address})`);
    },
  );

  test("leaves a whole address to Discord as it is, and words that aren't one", () => {
    for (const text of ["https://discord.gg/koala", "https://www.discord.gg/koala", "my discord.gg", "discord/koala"]) expect(oneLine(text, 100)).toBe(text);
    for (const between of [" ", "<", "|", "["]) expect(oneLine(`https://twitch.tv/koala${between}discord.gg/koala`, 100)).not.toContain("discord.gg/koala");
  });

  test("breaks mentions", () => {
    const line = oneLine("@everyone <@&123456789012345678>", 100);
    expect(line).not.toContain("@everyone");
    expect(line).not.toMatch(/<@/);
  });
});

test("formatLength", () => {
  expect([0, 29, 60, 48 * 60, 3600, 2 * 3600 + 13 * 60, -5].map(formatLength)).toEqual([
    "under a minute", "under a minute", "1m", "48m", "1h", "2h 13m", "under a minute",
  ]);
});

test("pictureUrl only passes addresses Discord can load", () => {
  expect(pictureUrl("https://cdn.example/a.png")).toBe("https://cdn.example/a.png");
  for (const bad of ["http://cdn.example/a.png", "data:image/png;base64,AA", "a.png", "", null, undefined]) expect(pictureUrl(bad)).toBeNull();
});
