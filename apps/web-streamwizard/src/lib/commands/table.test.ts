import { describe, expect, test } from "bun:test";
import { defaultCommand } from "@repo/commands/schema";
import type { AddedCommand } from "@/server/commands/load";
import { fromDraft, isIncomplete, newDraft } from "./draft";
import { isBasic, tabOf } from "./ready-made";
import { findEntries, isRemovable, removeText, tableEntries, takenNames } from "./table";

function own(name: string, answer: string, year = 0): AddedCommand {
  const { command } = fromDraft({ ...newDraft(), name, answer });
  return { id: name, updatedAt: null, command: command!, workflow: null, noSlash: null, readyMade: null, tab: null, uses: { year, month: 0 } };
}
const lurk: AddedCommand = { id: "lurk", updatedAt: null, command: defaultCommand("lurk"), workflow: null, noSlash: null, readyMade: null, tab: null, uses: null };
const entries = tableEntries({
  added: [own("specs", "Ryzen 7", 12), lurk, own("discord", "Join us", 340)],
  workflows: [{ workflowId: "w1", workflowName: "Death counter", name: "death", platform: "twitch", enabled: true }],
  unnamed: [],
  broken: [{ id: "b1", name: "zzz" }],
});
const names = (found: typeof entries) => found.map(({ name }) => name);

describe("the commands table", () => {
  test("is by name, with what is broken on top", () => expect(names(entries)).toEqual(["!zzz", "!death", "!discord", "!lurk", "!specs"]));
  test("finds a command by its name, with or without the !", () => {
    expect(names(findEntries(entries, "spec", "all"))).toEqual(["!specs"]);
    expect(names(findEntries(entries, " !SPEC", "all"))).toEqual(["!specs"]);
  });
  test("finds it by what it says, and by its workflow", () => {
    expect(names(findEntries(entries, "ryzen", "all"))).toEqual(["!specs"]);
    expect(names(findEntries(entries, "counter", "all"))).toEqual(["!death"]);
  });
  test("knows every name that is in use, also of a workflow", () => expect([...takenNames(entries)].sort()).toEqual(["!death", "!discord", "!lurk", "!specs", "!zzz"]));
  test("filters by kind", () => {
    expect(names(findEntries(entries, "", "messages"))).toEqual(["!discord", "!lurk", "!specs"]);
    expect(names(findEntries(entries, "", "workflows"))).toEqual(["!death"]);
    expect(names(findEntries(entries, "", "ready-made"))).toEqual(["!lurk"]);
  });
});

test("a workflow without a command is on top, and can't be removed here", () => {
  const all = tableEntries({ added: [lurk], workflows: [], broken: [], unnamed: [{ id: "w2", name: "Hype", enabled: true, answers: false }] });
  expect(names(all)).toEqual(["No command yet", "!lurk"]);
  expect(names(findEntries(all, "hype", "workflows"))).toEqual(["No command yet"]);
  expect(names(all.filter(isRemovable))).toEqual(["!lurk"]);
  expect([...takenNames(all)]).toEqual(["!lurk"]);
});

test("a workflow that is off is in the table, and leaves its name free", () => {
  const off = tableEntries({ added: [], broken: [], unnamed: [], workflows: [{ workflowId: "w1", workflowName: "Death counter", name: "death", platform: "twitch", enabled: false }] });
  expect(names(off)).toEqual(["!death"]);
  expect(takenNames(off).size).toBe(0);
});

describe("removing several", () => {
  const removable = entries.filter(isRemovable);
  test("is for everything but a workflow, which is deleted on its own page", () => expect(names(removable)).toEqual(["!zzz", "!discord", "!lurk", "!specs"]));
  test("says what can come back only when it is about one of those", () => {
    expect(removeText(removable)).toContain("ready-made ones again");
    expect(removeText(removable.filter(({ name }) => name === "!specs"))).toBe("They stop working, and you can't undo this.");
  });
});

test("a command of a tab next to Commands knows its tab, and is not a basic one", () => {
  expect([tabOf("timer"), tabOf("addquote"), tabOf("join"), tabOf("uptime")]).toEqual(["Timers", "Quotes", "Queue", null]);
  expect([isBasic("timer"), isBasic("uptime")]).toEqual([false, true]);
});

test("a command can't go on without its own text, or without the workflow it starts", () => {
  const death = { name: "Death", state: "on", readyMade: null, answers: false } as const;
  const starts = { ...defaultCommand("lurk"), builtin: null, startsWorkflow: true, workflowId: "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f" };
  expect([defaultCommand("lurk"), defaultCommand("socials")].map((command) => isIncomplete(command, null))).toEqual([false, true]);
  expect(isIncomplete({ ...starts, workflowId: null }, null)).toBe(true);
  expect(isIncomplete(starts, { ...death, state: "other_trigger" })).toBe(true);
  expect(isIncomplete(starts, death)).toBe(false);
});
