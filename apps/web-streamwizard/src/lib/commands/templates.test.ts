import { describe, expect, test } from "bun:test";
import { defaultCommand } from "@repo/commands/schema";
import type { CommandTemplate } from "@/server/commands/load";
import { findTemplates, NO_TEMPLATE_FILTERS, type TemplateFilters } from "./templates";

const template = (command: CommandTemplate["command"]): CommandTemplate => ({
  id: null, updatedAt: null, command, workflow: null, noSlash: null, readyMade: null, forMods: false, isBasic: false,
});
const lurk = defaultCommand("lurk");
const forRoles = (name: string, roles: typeof lurk.twitchWho.roles) =>
  template({ ...lurk, builtin: null, startsWorkflow: true, names: [name], twitchWho: { ...lurk.twitchWho, roles } });
const templates = [template(lurk), forRoles("settitle", ["moderator"]), forRoles("vips", ["vip"])];
const found = (filters: Partial<TemplateFilters>) => findTemplates(templates, { ...NO_TEMPLATE_FILTERS, ...filters }, false).map(({ command }) => command.names[0]);

describe("the ready-made window", () => {
  test("shows everything without a filter", () => expect(found({})).toEqual(["lurk", "settitle", "vips"]));
  test("finds one by its name, with or without the !, and by what it does", () => {
    expect(found({ search: " !SETT" })).toEqual(["settitle"]);
    expect(found({ search: "watching quietly" })).toEqual(["lurk"]);
  });
  test("filters by type", () => {
    expect(found({ type: "Message" })).toEqual(["lurk"]);
    expect(found({ type: "Workflow" })).toEqual(["settitle", "vips"]);
  });
  test("filters by who can use it", () => {
    expect(found({ who: "everyone" })).toEqual(["lurk"]);
    expect(found({ who: "mods" })).toEqual(["settitle"]);
  });
  test("uses the search and the filters together", () => expect(found({ search: "title", who: "everyone" })).toEqual([]));
});
