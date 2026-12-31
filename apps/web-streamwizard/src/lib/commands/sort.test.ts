import { describe, expect, test } from "bun:test";
import { defaultCommand } from "@repo/commands/schema";
import type { AudienceRole } from "@repo/workflows/audience/schema";
import type { AddedCommand } from "@/server/commands/load";
import { type Sort, sortEntries } from "./sort";
import { tableEntries } from "./table";

const lurk = defaultCommand("lurk");
const made = (name: string, role: AudienceRole, year: number | null, patch: Partial<typeof lurk> = {}): AddedCommand => ({
  id: name,
  updatedAt: null,
  command: { ...lurk, builtin: null, answer: "Hi", names: [name], enabled: true, onTwitch: true, onDiscord: false, twitchWho: { ...lurk.twitchWho, roles: [role] }, ...patch },
  workflow: null,
  noSlash: null,
  readyMade: null,
  tab: null,
  uses: year === null ? null : { year, month: 0 },
});
const entries = tableEntries({
  added: [made("ban", "moderator", 5), made("all", "everyone", 90, { enabled: false }), made("vip", "vip", null, { onDiscord: true })],
  workflows: [{ workflowId: "w", workflowName: "Death", name: "death", platform: "twitch", enabled: false }],
  broken: [{ id: "b", name: "zzz" }],
  unnamed: [],
});
const sorted = (by: Sort["by"], isReversed = false) => sortEntries(entries, { by, isReversed }).map(({ name }) => name);

describe("sorting the commands table", () => {
  test("by name, both ways, with what is broken on top", () => {
    expect(sorted("name")).toEqual(["!zzz", "!all", "!ban", "!death", "!vip"]);
    expect(sorted("name", true)).toEqual(["!zzz", "!vip", "!death", "!ban", "!all"]);
  });
  test("by uses: the most first, and what isn't counted last both ways", () => {
    expect(sorted("uses")).toEqual(["!zzz", "!all", "!ban", "!death", "!vip"]);
    expect(sorted("uses", true)).toEqual(["!zzz", "!ban", "!all", "!death", "!vip"]);
  });
  test("by who: everyone first, mods last, not by the alphabet", () => {
    expect(sorted("who")).toEqual(["!zzz", "!all", "!vip", "!ban", "!death"]);
    expect(sorted("who", true)).toEqual(["!zzz", "!ban", "!vip", "!all", "!death"]);
  });
  test("by status: on first, and by name within that", () => expect(sorted("status")).toEqual(["!zzz", "!ban", "!vip", "!all", "!death"]));
  test("by type and by where it works", () => {
    expect(sorted("type")).toEqual(["!zzz", "!all", "!ban", "!vip", "!death"]);
    expect(sorted("platforms", true)).toEqual(["!zzz", "!vip", "!all", "!ban", "!death"]);
  });
});
