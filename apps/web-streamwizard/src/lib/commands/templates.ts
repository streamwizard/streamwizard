import { builtinOf } from "@repo/commands/builtins";
import type { CommandTemplate } from "@/server/commands/load";
import { type CommandType, commandType, typedName, whoText } from "./describe";

export type TemplateFilters = { search: string; type: "all" | CommandType; who: "all" | "everyone" | "mods" };

export const NO_TEMPLATE_FILTERS: TemplateFilters = { search: "", type: "all", who: "all" };

export const templateText = ({ command, readyMade }: CommandTemplate): string => readyMade?.description ?? builtinOf(command.builtin)?.description ?? "";

/** The ready-made commands in two groups, by who they are for. */
export const templateGroups = (templates: readonly CommandTemplate[]) =>
  [
    { title: "For everyone", items: templates.filter(({ forMods }) => !forMods) },
    { title: "For you and your mods", items: templates.filter(({ forMods }) => forMods) },
  ].filter(({ items }) => items.length > 0);

/** By who can use it now, like the Who column: the streamer may have changed one they added. */
function fitsWho({ command }: CommandTemplate, who: TemplateFilters["who"], hasDiscord: boolean): boolean {
  if (who === "all") return true;
  const isForEveryone = whoText(command, hasDiscord) === "Everyone";
  return who === "everyone" ? isForEveryone : !isForEveryone && command.twitchWho.roles.includes("moderator");
}

/** The ones that fit the filters and have what was typed in their name or in what they do. */
export function findTemplates(templates: readonly CommandTemplate[], { search, type, who }: TemplateFilters, hasDiscord: boolean): CommandTemplate[] {
  const typed = typedName(search);
  return templates.filter(
    (template) =>
      (type === "all" || commandType(template.command) === type) &&
      fitsWho(template, who, hasDiscord) &&
      [...template.command.names, templateText(template)].join(" ").toLowerCase().includes(typed),
  );
}
