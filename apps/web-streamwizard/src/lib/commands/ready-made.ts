import type { BuiltinId } from "@repo/commands/builtins";
import { QUEUE_COMMANDS } from "@repo/commands/queue";
import type { ReadyMadeId } from "@repo/workflows/templates/ready-made";

type ReadyMadeIds = { workflows: readonly ReadyMadeId[]; builtins: readonly BuiltinId[] };

/** The ready-made commands that belong to a tab next to Commands. They are switched on there, so the templates leave them out. */
export const TAB_COMMANDS = {
  Timers: { workflows: ["timer"], builtins: [] },
  Quotes: { workflows: ["quote", "addquote", "removequote"], builtins: [] },
  Queue: { workflows: ["next", "setqueue"], builtins: QUEUE_COMMANDS },
} as const satisfies Record<string, ReadyMadeIds>;
export type CommandsTab = keyof typeof TAB_COMMANDS;

/** What "Add the basics" offers: what most channels have. */
const BASICS = new Set<BuiltinId | ReadyMadeId>(["commands", "uptime", "title", "game", "settitle", "setgame", "cmd"]);

export const isBasic = (id: BuiltinId | ReadyMadeId): boolean => BASICS.has(id);

/** The tab this ready-made command belongs to, or null when it is one for the templates. */
export function tabOf(id: BuiltinId | ReadyMadeId): CommandsTab | null {
  const tabs = Object.entries(TAB_COMMANDS) as [CommandsTab, ReadyMadeIds][];
  return tabs.find(([, { workflows, builtins }]) => [...workflows, ...builtins].includes(id))?.[0] ?? null;
}
