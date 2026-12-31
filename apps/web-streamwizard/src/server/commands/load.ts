import "server-only";

import { BUILTIN_IDS, type BuiltinId } from "@repo/commands/builtins";
import { type Command, commandFromRow, type CommandSettings, commandsFromRows, defaultCommand, type StartedWorkflow } from "@repo/commands/schema";
import { type NoSlash, slashCommands } from "@repo/commands/slash";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { type ChatCommandRow, type CommandWorkflow, listChatCommands, listCommandWorkflows } from "@repo/supabase/queries/commands/chat-commands";
import { countCommandUses, type UseTotals } from "@repo/supabase/queries/commands/command-uses";
import { getDiscordLimitsForUser } from "@repo/supabase/queries/discord/servers/limits";
import { getTwitchScopes } from "@repo/supabase/queries/twitch/scopes";
import { getUserStates } from "@repo/supabase/queries/users/user-states";
import { selectViewerStateDefinitions } from "@repo/supabase/queries/users/viewer-states";
import type { KnownValues } from "@repo/workflows/definition/saved-values";
import { READY_MADE, READY_MADE_IDS, type ReadyMadeId } from "@repo/workflows/templates/ready-made";
import type { AuthContext } from "@/lib/auth";
import { type CommandsTab, isBasic, TAB_COMMANDS, tabOf } from "@/lib/commands/ready-made";
import { orNull } from "@/lib/or-null";
import { valueKind, viewerKind } from "@/lib/values/kind";
import type { DiscordOptions } from "@/lib/workflows/discord-choices";
import { loadStepProducts } from "@/lib/workflows/limits";
import { loadDiscordOptions } from "@/server/workflows/discord-options";
import { isShown, listWorkflowCommands, type WorkflowCommand } from "./names";
import { templateCommand } from "./save";

/** A command in the list. `id` null: a ready-made command nobody changed or switched on. */
export type CommandItem = {
  id: string | null;
  /** When it was last saved. Null like the id. */
  updatedAt: string | null;
  command: CommandSettings;
  /** The workflow it starts. Null when it only answers, and when that one was deleted. */
  workflow: StartedWorkflow | null;
  /** Why it has no "/" in Discord. Null when it has, or isn't there. */
  noSlash: NoSlash | null;
  /** For a ready-made one that is a workflow: which, and what it does in one line. */
  readyMade: { id: ReadyMadeId; description: string } | null;
};

/** One the streamer made, for the builder of the workflow it starts. */
export type StartingCommand = Pick<CommandItem, "command" | "updatedAt" | "workflow"> & { id: string };

/** One in the table. */
export type AddedCommand = CommandItem & {
  /** The page next to Commands it was switched on at. */
  tab: CommandsTab | null;
  /** How often it was used. Null when that couldn't be read. */
  uses: UseTotals | null;
};

/** One in the templates window. It has an id once it was added. */
export type CommandTemplate = CommandItem & { forMods: boolean; isBasic: boolean };

export type CommandsPageData = {
  /** What the streamer made, and the ready-made ones they added or changed. */
  added: AddedCommand[];
  templates: CommandTemplate[];
  /** Saved, but its settings don't fit any more, so the bots skip it. */
  broken: { id: string; name: string }[];
  workflows: WorkflowCommand[];
  /** Workflows that start with a command, and have none yet. */
  unnamed: CommandWorkflow[];
  /** The workflows a command can start. */
  startable: CommandWorkflow[];
  /** "none": this account can't have the bot yet. "add": it isn't in a server yet. */
  bot: "none" | "add" | "ready";
  discord: DiscordOptions;
  maxSlash: number;
  values: KnownValues;
  /** What the streamer allowed at Twitch. Null when we don't know. */
  granted: string[] | null;
};

/** Whether commands can work in the streamer's Discord. */
export function botState(products: readonly string[], discord: Pick<DiscordOptions, "servers">): CommandsPageData["bot"] {
  if (!products.includes("discord_bot")) return "none";
  return discord.servers?.length === 0 ? "add" : "ready";
}

export async function loadStartingCommands({ supabase, user }: AuthContext, workflowId: string): Promise<StartingCommand[]> {
  const commands = commandsFromRows(await listChatCommands(supabase, user.id));
  return commands.filter((command) => command.workflowId === workflowId).map(({ id, updatedAt, workflow, ...command }) => ({ id, updatedAt, command, workflow }));
}

export async function loadChannelValues({ supabase, user }: AuthContext): Promise<KnownValues["channel"]> {
  // sys.* is the server's own, and a widget's object means nothing in a chat message.
  return Object.entries(await getUserStates(supabase, user.id))
    .filter(([key, value]) => !key.startsWith("sys.") && (value === null || typeof value !== "object"))
    .map(([key, value]) => ({ key, type: valueKind(value) }));
}

async function loadValues(ctx: AuthContext): Promise<KnownValues> {
  const [channel, viewer] = await Promise.all([loadChannelValues(ctx), selectViewerStateDefinitions(ctx.supabase, ctx.user.id)]);
  return {
    channel,
    viewer: viewer.map(({ key, label, value_type }) => ({ key, label, type: viewerKind(value_type) })),
  };
}

/** The saved commands, and the rows whose settings don't fit any more. */
function readRows(rows: readonly ChatCommandRow[]): { commands: Command[]; broken: ChatCommandRow[] } {
  const commands: Command[] = [];
  const broken: ChatCommandRow[] = [];
  for (const row of rows) {
    const command = commandFromRow(row);
    if (command) commands.push(command);
    else broken.push(row);
  }
  return { commands, broken };
}

/** The ready-made commands that are a workflow, as they are saved or as they start. Without a broken one. */
function readyMadeItems(ids: readonly ReadyMadeId[], commands: readonly Command[], broken: readonly ChatCommandRow[], noSlash: ReadonlyMap<string, NoSlash> = new Map()): CommandItem[] {
  return ids
    .filter((id) => !broken.some(({ workflow }) => workflow?.readyMade === id))
    .map((id) => {
      const { command: template, description } = READY_MADE[id];
      const readyMade = { id, description };
      const saved = commands.find(({ workflow }) => workflow?.readyMade === id);
      if (!saved) return { id: null, updatedAt: null, command: templateCommand(template, null), workflow: null, noSlash: null, readyMade };
      const { id: commandId, updatedAt, workflow, ...command } = saved;
      return { id: commandId, updatedAt, command, workflow, noSlash: noSlash.get(commandId) ?? null, readyMade };
    });
}

const itemOf = ({ id, updatedAt, workflow, ...command }: Command, noSlash?: ReadonlyMap<string, NoSlash>): CommandItem => ({ id, updatedAt, command, workflow, noSlash: noSlash?.get(id) ?? null, readyMade: null });

/** The ready-made commands that aren't a workflow, as they are saved or as they start. Without a broken one. */
function builtinItems(ids: readonly BuiltinId[], commands: readonly Command[], broken: readonly ChatCommandRow[], noSlash?: ReadonlyMap<string, NoSlash>): CommandItem[] {
  return ids
    .filter((id) => !broken.some(({ builtin }) => builtin === id))
    .map((id) => {
      const saved = commands.find(({ builtin }) => builtin === id);
      return saved ? itemOf(saved, noSlash) : { id: null, updatedAt: null, command: defaultCommand(id), workflow: null, noSlash: null, readyMade: null };
    });
}

/** The ready-made commands of a tab, for their switches there. */
export async function loadReadyMade({ supabase, user }: AuthContext, { workflows, builtins }: (typeof TAB_COMMANDS)[CommandsTab]): Promise<CommandItem[]> {
  const { commands, broken } = readRows(await listChatCommands(supabase, user.id));
  return [...builtinItems(builtins, commands, broken), ...readyMadeItems(workflows, commands, broken)];
}

const readyMadeIdOf = ({ command, readyMade }: CommandItem) => readyMade?.id ?? command.builtin;

/** The ready-made ones for the templates window: without those of a tab next to Commands. */
const templatesFrom = (items: readonly CommandItem[]): CommandTemplate[] =>
  items.flatMap((item) => {
    const id = readyMadeIdOf(item);
    if (id === null || tabOf(id) !== null) return [];
    return [{ ...item, forMods: item.readyMade !== null && READY_MADE[item.readyMade.id].command.who === "moderator", isBasic: isBasic(id) }];
  });

export async function loadCommandsPage(ctx: AuthContext): Promise<CommandsPageData> {
  const products = await loadStepProducts(ctx.user.id);
  const [rows, workflows, discord, limits, values, granted, startable, uses] = await Promise.all([
    listChatCommands(ctx.supabase, ctx.user.id),
    listWorkflowCommands(ctx, { alsoOff: true }),
    loadDiscordOptions(ctx.user.id, products),
    getDiscordLimitsForUser(supabaseAdmin, ctx.user.id),
    loadValues(ctx),
    getTwitchScopes(ctx.supabase),
    listCommandWorkflows(ctx.supabase, ctx.user.id),
    orNull(countCommandUses(ctx.supabase, ctx.user.id), "commands.count-uses", { userId: ctx.user.id }),
  ]);

  const { commands: saved, broken } = readRows(rows);
  const commands = saved.filter(isShown);
  const inDiscord = workflows.filter(({ platform, enabled }) => enabled && platform === "discord").map(({ name }) => name);
  const { without } = slashCommands(commands, { taken: new Set(inDiscord), room: Math.max(0, limits.max_commands - inDiscord.length) });
  const readyMade = readyMadeItems(READY_MADE_IDS, commands, broken, without);
  const isReadyMade = new Set(readyMade.map(({ id }) => id));
  const own = commands.filter(({ id, builtin }) => builtin === null && !isReadyMade.has(id)).map((command) => itemOf(command, without));
  const ready = [...builtinItems(BUILTIN_IDS, commands, broken, without), ...readyMade];

  const addedFrom = (item: CommandItem, tab: CommandsTab | null): AddedCommand => ({ ...item, tab, uses: uses && (uses.get(item.id!) ?? { year: 0, month: 0 }) });

  return {
    added: [...own.map((item) => addedFrom(item, null)), ...ready.filter(({ id }) => id !== null).map((item) => addedFrom(item, tabOf(readyMadeIdOf(item)!)))],
    templates: templatesFrom(ready),
    broken: broken.map(({ id, names }) => ({ id, name: names[0] ?? "" })),
    workflows,
    unnamed: startable.filter(({ id }) => !rows.some((row) => row.workflow_id === id)),
    startable,
    bot: botState(products, discord),
    discord,
    maxSlash: limits.max_commands,
    values,
    granted,
  };
}
