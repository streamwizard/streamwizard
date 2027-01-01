import { describe, expect, test } from "bun:test";
import { listReadyMade } from "./ready-made";
import { deleteText, findReadyMade, findWorkflows, type ListedWorkflow, type Sort, sortWorkflows, startText, startType, typesIn } from "./table";

const made = (name: string, triggerType: string | null, patch: Partial<ListedWorkflow> = {}): ListedWorkflow => ({
  id: name,
  name,
  enabled: true,
  isReadyMade: false,
  offByPlan: false,
  updatedAt: "2026-01-01T00:00:00.000Z",
  triggerType,
  triggerConfig: {},
  lastRun: null,
  command: null,
  ...patch,
});
const ran = (day: number, status = "completed") => ({ lastRun: { status, startedAt: `2026-01-0${day}T00:00:00.000Z` } });

const raid = made("Raid", "twitch.raid", ran(2));
const death = made("Death", "command.used", { command: "!death", ...ran(3) });
const joined = made("Joined", "discord.member_joined", { enabled: false });
const broken = made("Zzz", "twitch.raid", ran(1, "failed"));
const all = [raid, broken, joined, death];
const names = (workflows: readonly { name: string }[]) => workflows.map(({ name }) => name);
const sorted = (by: Sort["by"], isReversed = false) => names(sortWorkflows(all, { by, isReversed }));

describe("sorting the workflows, with one that failed always on top", () => {
  test("by name", () => {
    expect(sorted("name")).toEqual(["Zzz", "Death", "Joined", "Raid"]);
    expect(sorted("name", true)).toEqual(["Zzz", "Raid", "Joined", "Death"]);
  });
  test("by type", () => expect(sorted("type")).toEqual(["Zzz", "Death", "Joined", "Raid"]));
  test("by last run: the newest first, and what never ran last both ways", () => {
    expect(sorted("lastRun")).toEqual(["Zzz", "Death", "Raid", "Joined"]);
    expect(sorted("lastRun", true)).toEqual(["Zzz", "Raid", "Death", "Joined"]);
  });
  test("by status: on first", () => expect(sorted("status")).toEqual(["Zzz", "Death", "Raid", "Joined"]));
  test("one without a start, without its command, or off because of the plan is on top too", () => {
    const waiting = [made("No start", null), made("No command", "command.used"), made("Plan", "twitch.raid", { enabled: false, offByPlan: true })];
    expect(names(sortWorkflows([raid, ...waiting], { by: "name", isReversed: false }))).toEqual(["No command", "No start", "Plan", "Raid"]);
  });
});

test("the type is where it starts, and nothing without a start", () => {
  expect(all.map(({ triggerType }) => startType(triggerType))).toEqual(["Twitch", "Twitch", "Discord", "Command"]);
  expect([startType(null), startType("gone.step")]).toEqual([null, null]);
  expect(typesIn(["Twitch", null, "Command", "Twitch"])).toEqual(["Command", "Twitch"]);
});

test("says what people type, or that there is no command yet", () => {
  expect(startText(death)).toBe("When someone types !death");
  expect(startText({ ...death, command: null })).toContain("no command yet");
  expect(startText(made("New", null))).toBe("Pick what starts it");
});

test("finds a workflow by its name, by its command and by type", () => {
  expect(names(findWorkflows(all, " raid", null))).toEqual(["Raid", "Zzz"]);
  expect(names(findWorkflows(all, "!DEATH", null))).toEqual(["Death"]);
  expect(names(findWorkflows(all, "", "Discord"))).toEqual(["Joined"]);
  expect(findWorkflows(all, "raid", "Discord")).toEqual([]);
});

test("the question before deleting only says what goes with these", () => {
  expect(deleteText([raid], {})).toBe("It stops right away, and its history goes with it. This can't be undone.");
  expect(deleteText([raid], { Raid: "refused" })).not.toContain("library");
  expect(deleteText([raid], { Raid: "live" })).toContain("It also leaves the library.");
  expect(deleteText([death], {})).toContain("Its command goes too.");
  expect(deleteText([raid, { ...death, isReadyMade: true }], {})).toContain("Commands that start them go too. You can add ready-made commands again");
});

test("every ready-made workflow has a type, and the Discord ones need the bot", () => {
  const readyMade = listReadyMade();
  expect(readyMade.filter(({ type }) => type === null)).toEqual([]);
  expect(readyMade.find(({ slug }) => slug === "discord-thank-raiders")).toMatchObject({ type: "Twitch", needsBot: true });
  expect(readyMade.find(({ slug }) => slug === "death-counter")).toMatchObject({ type: "Command", needsBot: false });
  expect(findReadyMade(readyMade, "death", "Command").map(({ slug }) => slug)).toEqual(["death-counter"]);
});
