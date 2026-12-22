import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseChallengeReadme } from "@repo/cms";
import { categoryLabel, commandCopyText, commandParts, groupSettings, settingCommand, settingExample } from "./commands";

// The real README of the first challenge, the same fixture @repo/cms tests its parser with.
const README = readFileSync(
  join(import.meta.dir, "../../../../../packages/cms/src/__fixtures__/random-letter-blocks-readme.md"),
  "utf8",
);

describe("commandParts", () => {
  it("splits placeholders off the command", () => {
    expect(commandParts("/challenge skip [letter]")).toEqual([
      { text: "/challenge skip ", arg: false },
      { text: "[letter]", arg: true },
    ]);
    expect(commandParts("/challenge set round play-seconds <value>").at(-1)).toEqual({ text: "<value>", arg: true });
    expect(commandParts("/challenge start")).toEqual([{ text: "/challenge start", arg: false }]);
  });

  it("keeps the spaces between several placeholders", () => {
    expect(commandParts("/challenge set [category] [setting] [value]").map((part) => part.text)).toEqual([
      "/challenge set ",
      "[category]",
      " ",
      "[setting]",
      " ",
      "[value]",
    ]);
  });
});

describe("commandCopyText", () => {
  it("copies up to the first placeholder, ending in one space", () => {
    expect(commandCopyText("/challenge skip [letter]")).toBe("/challenge skip ");
    expect(commandCopyText("/challenge set [category] [setting] [value]")).toBe("/challenge set ");
    expect(commandCopyText(settingCommand({ category: "round", name: "play-seconds" }))).toBe(
      "/challenge set round play-seconds ",
    );
  });

  it("copies a command without placeholders as is", () => {
    expect(commandCopyText("/challenge reset world")).toBe("/challenge reset world");
  });
});

describe("groupSettings", () => {
  it("groups the README's settings and keeps its order", () => {
    const groups = groupSettings(parseChallengeReadme(README).settings);
    expect(groups.map((group) => [group.category, group.settings.length])).toEqual([
      ["round", 5],
      ["letters", 5],
      ["area", 5],
      ["effects", 4],
      ["performance", 2],
      ["general", 1],
      ["respawn", 2],
    ]);
    expect(groups[0]!.settings.map((setting) => setting.name)).toEqual([
      "play-seconds",
      "letter-seconds",
      "play-seconds-step",
      "min-play-seconds",
      "countdown",
    ]);
  });

  it("puts a category that comes back later with its first rows", () => {
    const setting = (category: string, name: string) => ({ category, name, default: "", description: "", config_key: "" });
    const groups = groupSettings([setting("a", "1"), setting("b", "2"), setting("a", "3")]);
    expect(groups.map((group) => [group.category, group.settings.map((item) => item.name)])).toEqual([
      ["a", ["1", "3"]],
      ["b", ["2"]],
    ]);
    expect(groupSettings([])).toEqual([]);
  });
});

describe("settingExample", () => {
  const setting = (value: string) => ({ category: "round", name: "play-seconds", default: value, description: "", config_key: "" });

  it("fills in the default", () => {
    expect(settingExample(setting("60"))).toBe("/challenge set round play-seconds 60");
    expect(settingExample(setting("`10,3,2,1`"))).toBe("/challenge set round play-seconds 10,3,2,1");
  });

  it("skips a default you can't type as one word", () => {
    expect(settingExample(setting(""))).toBeNull();
    expect(settingExample(setting("`A` to `Z` without K"))).toBeNull();
  });
});

describe("categoryLabel", () => {
  it("capitalizes the first letter", () => {
    expect(categoryLabel("round")).toBe("Round");
    expect(categoryLabel("")).toBe("");
  });
});
