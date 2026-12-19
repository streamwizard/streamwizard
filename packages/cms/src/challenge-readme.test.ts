import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseChallengeReadme, splitTableRow } from "./challenge-readme";

// A copy of plugins/random-letter-blocks/README.md from streamwizard/minecraft-challenges.
const README = readFileSync(join(import.meta.dir, "__fixtures__/random-letter-blocks-readme.md"), "utf8");

describe("parseChallengeReadme on a real README", () => {
  const { commands, settings } = parseChallengeReadme(README);

  it("finds every command, in order", () => {
    expect(commands.map((c) => c.command)).toEqual([
      "/challenge start",
      "/challenge stop",
      "/challenge reset game",
      "/challenge reset world",
      "/challenge skip [letter]",
      "/challenge test [letter]",
      "/challenge set [category] [setting] [value]",
      "/challenge intro",
      "/challenge help",
    ]);
    expect(commands[0]?.description).toBe("Start the challenge");
    expect(commands[8]?.description).toBe("Show all commands. `/challenge` on its own does the same");
  });

  it("finds every setting under its category", () => {
    expect(settings).toHaveLength(24);
    expect([...new Set(settings.map((s) => s.category))]).toEqual([
      "round",
      "letters",
      "area",
      "effects",
      "performance",
      "general",
      "respawn",
    ]);
    expect(settings[2]).toEqual({
      category: "round",
      name: "play-seconds-step",
      default: "5",
      description: "Seconds less play time each round. `0` = same every round",
      config_key: "harder.play-seconds-step",
    });
  });

  it("keeps inline code in defaults that aren't one code span", () => {
    expect(settings.find((s) => s.name === "overworld")?.default).toBe("`A` to `Z` without K, Q, U, V, X, Z");
  });
});

describe("parseChallengeReadme", () => {
  it("is empty for a README without tables", () => {
    expect(parseChallengeReadme("# Hi\n\nNo tables here.")).toEqual({ commands: [], settings: [] });
  });

  it("ignores tables in code blocks, settings without a category and rows that aren't commands", () => {
    const md = [
      "```",
      "| Command | What it does |",
      "|---|---|",
      "| `/fake` | no |",
      "```",
      "## Settings",
      "| Setting | Default |",
      "|---|---|",
      "| `orphan` | `1` |",
      "## Commands",
      "| Command | What it does |",
      "|---|---|",
      "| `not-a-command` | no slash |",
      "| `/real` | yes |",
    ].join("\n");
    expect(parseChallengeReadme(md)).toEqual({ commands: [{ command: "/real", description: "yes" }], settings: [] });
  });

  it("reads columns by name, not position", () => {
    const md = ["### Round", "| Default | Setting |", "|---|---|", "| `60` | `play-seconds` |"].join("\n");
    expect(parseChallengeReadme(md).settings).toEqual([
      { category: "round", name: "play-seconds", default: "60", description: "", config_key: "" },
    ]);
  });
});

describe("splitTableRow", () => {
  it("keeps pipes inside code and escaped pipes", () => {
    expect(splitTableRow("| `a|b` | c \\| d | e |")).toEqual(["`a|b`", "c | d", "e"]);
  });
});
