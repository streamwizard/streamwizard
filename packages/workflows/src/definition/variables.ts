import { getStep } from "../catalog/registry";
import { valueName } from "../catalog/state";
import { type FieldDef, type OutputDef, outputsOf } from "../catalog/types";
import { WEEKDAY_OPTIONS } from "../schedule/schedule";
import { GLOBAL_VARIABLES } from "../variables/resolve";
import { channelValuesIn, type KnownValues, savedValueKind } from "./saved-values";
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
  /** That message is a poll, for "discord_poll" fields. */
  discordPoll?: true;
  /** Somebody's name on its own (OutputDef.namesPerson). */
  namesPerson?: true;
  /** Names something of the streamer's own account (OutputDef.ownAccount). */
  ownAccount?: true;
  /** A link to a picture in the streamer's own media (OutputDef.picture). */
  picture?: true;
  /** Left out of the value pickers, still valid where it's used (OutputDef.hidden). */
  hidden?: boolean;
  /** Text a viewer typed, which may be a number (OutputDef.typed). */
  typed?: boolean;
  /** A fixed set of values (OutputDef.options): pickers offer a dropdown. */
  options?: readonly { value: string; label: string }[];
  /** A time of day, or a member's roles (OutputDef.format): checks have their own words for it. */
  format?: OutputDef["format"];
};

const GLOBAL_LABELS: Record<(typeof GLOBAL_VARIABLES)[number], string> = {
  random_number: "Random number (1 to 100)",
  date: "Today's date",
  time: "Current time",
  weekday: "Day of the week",
};

export type GlobalCategory = "time" | "random" | "channel_values" | "viewer_values";

/** The built-in values' groups, in the order the pickers show them. */
export const GLOBAL_CATEGORY_LABELS: Record<GlobalCategory, string> = {
  time: "Time and date",
  random: "Random",
  channel_values: "Saved values",
  viewer_values: "The viewer's saved values",
};

const GLOBAL_CATEGORY: Record<(typeof GLOBAL_VARIABLES)[number], GlobalCategory> = {
  random_number: "random",
  date: "time",
  time: "time",
  weekday: "time",
};

/**
 * Every value in this workflow: the trigger's outputs, the outputs of action
 * steps, the built-in globals and the saved values. For names and labels; what
 * one step can use is `variablesBefore`.
 */
export function listVariables(def: WorkflowDefinition, values?: KnownValues): WorkflowVariable[] {
  const variables: WorkflowVariable[] = [];
  for (const node of def.nodes) {
    const step = getStep(node.type);
    if (!step) continue;
    const prefix = step.kind === "trigger" ? "event" : `steps.${node.id}`;
    const savedKind = savedValueKind(node, def, values);
    for (const output of outputsOf(step, node.config)) {
      // "The value" of a saved value is a number when the value is, so checks can compare it.
      const type = output.key === "value" && savedKind ? savedKind : output.type;
      const extra = {
        ...(output.person ? { person: output.person } : {}),
        ...(output.discordPerson ? { discordPerson: output.discordPerson } : {}),
        ...(output.discordChannel ? { discordChannel: output.discordChannel } : {}),
        ...(output.discordMessage ? { discordMessage: output.discordMessage } : {}),
        ...(output.discordPoll ? { discordPoll: output.discordPoll } : {}),
        ...(output.namesPerson ? { namesPerson: output.namesPerson } : {}),
        ...(output.ownAccount ? { ownAccount: output.ownAccount } : {}),
        ...(output.picture ? { picture: output.picture } : {}),
        ...(output.hidden ? { hidden: true } : {}),
        ...(output.typed ? { typed: true } : {}),
        ...(output.options ? { options: output.options } : {}),
        ...(output.format ? { format: output.format } : {}),
      };
      variables.push({ path: `${prefix}.${output.key}`, label: output.label, type, source: node.label ?? step.label, nodeId: node.id, ...extra });
    }
  }
  for (const name of GLOBAL_VARIABLES) {
    const type = name === "random_number" ? "number" : "string";
    variables.push({ path: `global.${name}`, label: GLOBAL_LABELS[name], type, source: "Always", category: GLOBAL_CATEGORY[name], ...(name === "time" ? { format: "time" as const } : {}), ...(name === "weekday" ? { options: WEEKDAY_OPTIONS } : {}) });
  }
  for (const { key, type } of channelValuesIn(def, values)) {
    variables.push({ path: `state.${key}`, label: valueName(key), type, source: "Saved value", category: "channel_values" });
  }
  for (const value of values?.viewer ?? []) {
    variables.push({ path: `viewer.${value.key}`, label: value.label || valueName(value.key), type: value.type, source: "The viewer's saved value", category: "viewer_values" });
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
export function variablesBefore(def: WorkflowDefinition, nodeId: string, values?: KnownValues): WorkflowVariable[] {
  const earlier = stepsBefore(def, nodeId);
  return listVariables(def, values).filter((variable) => variable.nodeId === undefined || earlier.has(variable.nodeId));
}

/** The person who starts the workflow (the raider, the chatter), or null when nobody does ("When I go live"). The same one as `eventPerson`. */
export function startingPerson(def: WorkflowDefinition): WorkflowVariable | null {
  return listVariables(def).find((variable) => variable.person && variable.path.startsWith("event.")) ?? null;
}

/** The values one setting can use: those from before its step, and the step's own when it is filled in late enough (`FieldDef.ownValues`). */
export function variablesForField(def: WorkflowDefinition, nodeId: string, field: Pick<FieldDef, "ownValues">, values?: KnownValues): WorkflowVariable[] {
  const before = variablesBefore(def, nodeId, values);
  return field.ownValues ? [...listVariables(def).filter((variable) => variable.nodeId === nodeId), ...before] : before;
}

/** The values the pickers offer: everything but hidden ones, plus `keep` (the value already chosen) so it still shows. */
export function pickableVariables(variables: readonly WorkflowVariable[], keep?: string): WorkflowVariable[] {
  return variables.filter((variable) => !variable.hidden || variable.path === keep);
}

/** The values a number box offers: numbers, and what a viewer typed ("!setdeaths 12"). `keep` is the one already chosen. */
export function numberVariables(variables: readonly WorkflowVariable[], keep?: string): WorkflowVariable[] {
  return pickableVariables(variables, keep).filter((variable) => variable.type === "number" || variable.typed || variable.path === keep);
}
