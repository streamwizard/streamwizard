import { describe, expect, it } from "bun:test";
import {
  MAX_CHALLENGE_SETTINGS,
  MAX_QUICK_START_STEPS,
  cleanChallengeCommandsAttrs,
  cleanChallengeSettingsAttrs,
  type ChallengeSetting,
} from "@repo/cms";
import {
  EMPTY_STEP,
  categoryGroups,
  categoryWarning,
  commandWarning,
  draftCommands,
  draftSettings,
  draftSteps,
  emptySetting,
  movedRow,
  movedSetting,
  newCategoryName,
  patchedRow,
  renamedCategory,
  settingWarning,
  withCategory,
  withRow,
  withSetting,
  withoutCategory,
  withoutRow,
} from "./challenge-rows";

const setting = (category: string, name: string): ChallengeSetting => ({ ...emptySetting(category), name });
const names = (settings: ChallengeSetting[]) => settings.map((row) => `${row.category}.${row.name}`);

describe("draft rows", () => {
  it("keep empty and half-typed rows, as strings", () => {
    expect(draftCommands({ commands: [{ command: "" }, { command: "challenge", description: 3 }, "x"] })).toEqual([
      { command: "", description: "" },
      { command: "challenge", description: "" },
    ]);
    expect(draftSteps({ steps: [{ title: " Play ", body: "" }] })).toEqual([{ title: " Play ", body: "" }]);
    expect(draftSettings({ settings: [{ name: "pool" }] })).toEqual([{ ...emptySetting(""), name: "pool" }]);
  });

  it("read nothing from missing or broken attrs, and stop at the limit", () => {
    expect(draftCommands({})).toEqual([]);
    expect(draftSettings({ settings: "nope" })).toEqual([]);
    expect(draftSteps({ steps: Array.from({ length: 9 }, () => EMPTY_STEP) })).toHaveLength(MAX_QUICK_START_STEPS);
  });
});

describe("list edits", () => {
  const rows = ["a", "b", "c"];

  it("add, remove and patch without touching the original", () => {
    expect(withRow(rows, "d", 10)).toEqual(["a", "b", "c", "d"]);
    expect(withRow(rows, "x", 10, 1)).toEqual(["a", "x", "b", "c"]);
    expect(withRow(rows, "d", 3)).toEqual(rows);
    expect(withoutRow(rows, 1)).toEqual(["a", "c"]);
    expect(patchedRow([{ a: 1, b: 2 }], 0, { b: 3 })).toEqual([{ a: 1, b: 3 }]);
    expect(rows).toEqual(["a", "b", "c"]);
  });

  it("move a row one place and stay put at the ends", () => {
    expect(movedRow(rows, 1, -1)).toEqual(["b", "a", "c"]);
    expect(movedRow(rows, 1, 1)).toEqual(["a", "c", "b"]);
    expect(movedRow(rows, 0, -1)).toEqual(rows);
    expect(movedRow(rows, 2, 1)).toEqual(rows);
  });
});

describe("settings by category", () => {
  const settings = [setting("round", "play"), setting("letters", "pool"), setting("round", "rounds")];

  it("group by category in first-seen order, with list positions", () => {
    expect(categoryGroups(settings)).toEqual([
      { category: "round", indexes: [0, 2] },
      { category: "letters", indexes: [1] },
    ]);
  });

  it("rename and delete a whole category", () => {
    expect(names(renamedCategory(settings, "round", "game"))).toEqual(["game.play", "letters.pool", "game.rounds"]);
    expect(names(renamedCategory(settings, "round", "letters"))).toEqual(["letters.play", "letters.pool", "letters.rounds"]);
    expect(names(withoutCategory(settings, "round"))).toEqual(["letters.pool"]);
  });

  it("add a setting after the category's last one", () => {
    const added = withSetting(settings, "round");
    expect(added.index).toBe(3);
    expect(names(added.settings)).toEqual(["round.play", "letters.pool", "round.rounds", "round."]);
    expect(withSetting(settings, "letters").index).toBe(2);
    const full = Array.from({ length: MAX_CHALLENGE_SETTINGS }, () => setting("a", "b"));
    expect(withSetting(full, "a")).toEqual({ settings: full, index: null });
  });

  it("add a category with a free name and one empty setting", () => {
    expect(newCategoryName(settings)).toBe("untitled");
    expect(newCategoryName([setting("untitled", "a"), setting("untitled-2", "b")])).toBe("untitled-3");
    const added = withCategory(settings);
    expect(added).toEqual({ settings: [...settings, emptySetting("untitled")], category: "untitled", index: 3 });
  });

  it("move a setting within its category, skipping the others", () => {
    const down = movedSetting(settings, 0, 1);
    expect(down.index).toBe(2);
    expect(names(down.settings)).toEqual(["round.rounds", "letters.pool", "round.play"]);
    expect(movedSetting(settings, 0, -1)).toEqual({ settings, index: 0 });
    expect(movedSetting(settings, 1, 1)).toEqual({ settings, index: 1 });
  });
});

describe("rows that won't be saved", () => {
  it("warn about a command without a slash or without a command, like sanitizing drops them", () => {
    const rows = [
      { command: "/challenge start", description: "" },
      { command: "challenge stop", description: "" },
      { command: " ", description: "Stops it." },
      { command: "", description: "" },
    ];
    expect(rows.map(commandWarning).map(Boolean)).toEqual([false, true, true, false]);
    // Every row that's dropped without a word is an empty one.
    expect(cleanChallengeCommandsAttrs({ commands: rows }).commands).toEqual([rows[0]!]);
  });

  it("warn about a setting without a name, and a category without one", () => {
    expect(settingWarning(setting("round", "play"))).toBeNull();
    expect(settingWarning({ ...emptySetting("round"), default: "60" })).not.toBeNull();
    expect(settingWarning(emptySetting("round"))).toBeNull();
    expect(categoryWarning("round")).toBeNull();
    expect(categoryWarning("  ")).not.toBeNull();
    expect(cleanChallengeSettingsAttrs({ settings: [setting(" ", "play"), setting("round", "")] }).settings).toEqual([]);
  });
});
