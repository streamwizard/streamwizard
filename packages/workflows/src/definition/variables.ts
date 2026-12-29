import { getStep } from "../catalog/registry";
import { type FieldDef, outputsOf } from "../catalog/types";
import { WEEKDAY_OPTIONS } from "../schedule/schedule";
import { GLOBAL_VARIABLES } from "../variables/resolve";
import type { WorkflowDefinition, WorkflowEdge } from "./schema";

export type WorkflowVariable = {
  /** What goes between the braces: `event.from.name`, `steps.n2.clip_url`, `global.date`. */
  path: string;
  label: string;
  type: "string" | "number" | "boolean";
  /** Who it comes from, in words: the step's own name, else its label, or "Always". */
  source: string;
  /** The step it comes from; built-in values have none and a `category` instead. */
  nodeId?: string;
  /** For built-in values: which group the pickers list it under (GLOBAL_CATEGORY_LABELS). */
  category?: GlobalCategory;
  /** Set when the value is a Twitch user id: who it is ("Raider"), for "user" fields. */
  person?: string;
  /** Set when the value is a Discord member's id: who it is ("Member"), for "discord_user" fields. */
  discordPerson?: string;
  /** Set when the value is the id of a Discord channel or thread: which one ("New thread"), for "discord_channel" fields. */
  discordChannel?: string;
  /** The id of a Discord message this workflow sent, for "discord_message" fields. */
  discordMessage?: true;
  /** Names something of the streamer's own account (OutputDef.ownAccount). */
  ownAccount?: true;
  /** Left out of the value pickers, still valid where it's used (OutputDef.hidden). */
  hidden?: boolean;
  /** A fixed set of values (OutputDef.options): pickers offer a dropdown. */
  options?: readonly { value: string; label: string }[];
  /** A time of day (OutputDef.format): checks offer before and after. */
  format?: "time";
};

const GLOBAL_LABELS: Record<(typeof GLOBAL_VARIABLES)[number], string> = {
  random_number: "Random number (1 to 100)",
  date: "Today's date",
  time: "Current time",
  weekday: "Day of the week",
};

export type GlobalCategory = "time" | "random";

/** The built-in values' groups, in the order the pickers show them. */
export const GLOBAL_CATEGORY_LABELS: Record<GlobalCategory, string> = {
  time: "Time and date",
  random: "Random",
};

const GLOBAL_CATEGORY: Record<(typeof GLOBAL_VARIABLES)[number], GlobalCategory> = {
  random_number: "random",
  date: "time",
  time: "time",
  weekday: "time",
};

/**
 * Every value in this workflow: the trigger's outputs, the outputs of action
 * steps and the built-in globals. For names and labels; what one step can use
 * is `variablesBefore`.
 */
export function listVariables(def: WorkflowDefinition): WorkflowVariable[] {
  const variables: WorkflowVariable[] = [];
  for (const node of def.nodes) {
    const step = getStep(node.type);
    if (!step) continue;
    const prefix = step.kind === "trigger" ? "event" : `steps.${node.id}`;
    for (const output of outputsOf(step, node.config)) {
      const extra = {
        ...(output.person ? { person: output.person } : {}),
        ...(output.discordPerson ? { discordPerson: output.discordPerson } : {}),
        ...(output.discordChannel ? { discordChannel: output.discordChannel } : {}),
        ...(output.discordMessage ? { discordMessage: output.discordMessage } : {}),
        ...(output.ownAccount ? { ownAccount: output.ownAccount } : {}),
        ...(output.hidden ? { hidden: true } : {}),
        ...(output.options ? { options: output.options } : {}),
        ...(output.format ? { format: output.format } : {}),
      };
      variables.push({ path: `${prefix}.${output.key}`, label: output.label, type: output.type, source: node.label ?? step.label, nodeId: node.id, ...extra });
    }
  }
  for (const name of GLOBAL_VARIABLES) {
    const type = name === "random_number" ? "number" : "string";
    variables.push({ path: `global.${name}`, label: GLOBAL_LABELS[name], type, source: "Always", category: GLOBAL_CATEGORY[name], ...(name === "time" ? { format: "time" as const } : {}), ...(name === "weekday" ? { options: WEEKDAY_OPTIONS } : {}) });
  }
  return variables;
}

/**
 * The steps that ran and worked when this one starts: those on its way from
 * the trigger, which is one of them. "Wait for something" counts on both its
 * ways out; a step that didn't work doesn't on that way.
 */
export function stepsBefore(def: WorkflowDefinition, nodeId: string): Set<string> {
  const earlier = new Set<string>();
  const passed = new Set<string>();
  let into = def.edges.find((edge) => edge.to === nodeId);
  while (into && !passed.has(into.from)) {
    const { from, kind }: WorkflowEdge = into;
    passed.add(from);
    if (kind !== "failed") earlier.add(from);
    into = def.edges.find((edge) => edge.to === from);
  }
  return earlier;
}

/**
 * The values a step can use when it runs: the built-in ones and those of the
 * steps before it, not its own or later ones. The save check uses the same
 * list, so a chip the builder offers is never rejected on save.
 */
export function variablesBefore(def: WorkflowDefinition, nodeId: string): WorkflowVariable[] {
  const earlier = stepsBefore(def, nodeId);
  return listVariables(def).filter((variable) => variable.nodeId === undefined || earlier.has(variable.nodeId));
}

/** The values one setting can use: those from before its step, and the step's own when it is filled in late enough (`FieldDef.ownValues`). */
export function variablesForField(def: WorkflowDefinition, nodeId: string, field: Pick<FieldDef, "ownValues">): WorkflowVariable[] {
  const before = variablesBefore(def, nodeId);
  return field.ownValues ? [...listVariables(def).filter((variable) => variable.nodeId === nodeId), ...before] : before;
}

/** The values the pickers offer: everything but hidden ones, plus `keep` (the value already chosen) so it still shows. */
export function pickableVariables(variables: readonly WorkflowVariable[], keep?: string): WorkflowVariable[] {
  return variables.filter((variable) => !variable.hidden || variable.path === keep);
}
