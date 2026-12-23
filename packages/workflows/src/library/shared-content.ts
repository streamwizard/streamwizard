import { z } from "zod";
import { getStep } from "../catalog/registry";
import { type FieldDef, type FieldInput, isFieldShown, type StepDef, type StepProduct } from "../catalog/types";
import type { Audience } from "../audience/schema";
import type { Condition } from "../conditions/evaluate";
import { type WorkflowDefinition, WorkflowDefinitionSchema, type WorkflowNode } from "../definition/schema";
import { startInTimeZone } from "../definition/time-zone";
import { listVariables } from "../definition/variables";
import { templatePaths } from "../variables/resolve";

/**
 * A workflow in the public library. It leaves out everything that belongs to
 * the maker's own account or names a person, so what is shared works for
 * anyone and says nothing about them: `makeShared` takes those settings out
 * and remembers which, `copyShared` turns it into someone's own workflow.
 *
 * Only settings the panel shows are shared. A setting that is hidden right
 * now can still hold something from before, which the maker wouldn't see in
 * the preview.
 */

export const SharedContentSchema = z.object({
  definition: WorkflowDefinitionSchema,
  /** The settings that were taken out: whoever uses it fills these in. */
  leftOut: z.array(z.object({ nodeId: z.string().max(40), field: z.string().max(60) })).max(1000),
});
export type SharedContent = z.infer<typeof SharedContentSchema>;

/** Every input has to say what happens to it, so a new one can't be shared by accident. */
const HOW_TO_SHARE: Record<FieldInput, "share" | "leave_out" | "clean"> = {
  text: "share",
  template: "share",
  number: "share",
  boolean: "share",
  select: "share",
  duration_seconds: "share",
  cooldown: "share",
  random_paths: "share",
  choices: "share",
  user: "clean",
  condition: "clean",
  paths: "clean",
  audience: "clean",
  discord_embed: "clean",
  schedule: "clean",
  reward: "leave_out",
  image: "leave_out",
  sound: "leave_out",
  video: "leave_out",
  overlay_player: "leave_out",
  overlay_element: "leave_out",
  overlay_text: "leave_out",
  overlay_timer: "leave_out",
};

type Cleaned = { value?: unknown; changed: boolean };

/** Whether a setting names a person or channel outright, instead of taking it from the event. */
function namesSomeone(field: FieldDef, value: unknown): boolean {
  if (field.input !== "user" && field.twitchLookup !== "channel") return false;
  return typeof value === "string" && value !== "" && templatePaths(value).length === 0;
}

/** The values in this workflow that hold someone's name or id. */
function peoplePaths(def: WorkflowDefinition): Set<string> {
  const paths = new Set<string>();
  for (const variable of listVariables(def)) {
    if (!variable.person) continue;
    const prefix = variable.path.replace(/id$/, "");
    for (const key of ["id", "name", "login"]) paths.add(`${prefix}${key}`);
  }
  return paths;
}

/** A check without the names of people it compares with. The check itself stays, to be filled in. */
function withoutPeople(condition: Condition, people: ReadonlySet<string>): { condition: Condition; changed: boolean } {
  if ("field" in condition) {
    if (!people.has(condition.field) || condition.value === undefined) return { condition, changed: false };
    return { condition: { field: condition.field, op: condition.op }, changed: true };
  }
  if ("not" in condition) {
    const inner = withoutPeople(condition.not, people);
    return { condition: { not: inner.condition }, changed: inner.changed };
  }
  const group = "all" in condition ? condition.all : condition.any;
  const children = group.map((child) => withoutPeople(child, people));
  const next = children.map((child) => child.condition);
  return { condition: "all" in condition ? { all: next } : { any: next }, changed: children.some((child) => child.changed) };
}

/** Pictures in a Discord embed come from the maker's own media. */
const EMBED_PICTURES = ["authorIconUrl", "thumbnailUrl", "imageUrl"] as const;

function clean(field: FieldDef, value: unknown, people: ReadonlySet<string>): Cleaned {
  switch (field.input) {
    case "condition": {
      const { condition, changed } = withoutPeople(value as Condition, people);
      return { value: condition, changed };
    }
    case "paths": {
      const paths = (value as { when: Condition }[]).map((path) => ({ path, ...withoutPeople(path.when, people) }));
      return { value: paths.map(({ path, condition }) => ({ ...path, when: condition })), changed: paths.some((p) => p.changed) };
    }
    case "audience": {
      const audience = value as Audience;
      return { value: { ...audience, allowUsers: [], blockUsers: [] }, changed: audience.allowUsers.length + audience.blockUsers.length > 0 };
    }
    case "discord_embed": {
      if (!value) return { value, changed: false };
      const embed = { ...(value as Record<string, unknown>) };
      const changed = EMBED_PICTURES.some((key) => embed[key]);
      for (const key of EMBED_PICTURES) embed[key] = "";
      return { value: embed, changed };
    }
    case "schedule":
      // Whoever uses it gets their own timezone (copyShared); the maker's says where they live.
      return { value: { ...(value as object), timeZone: "UTC" }, changed: false };
    default:
      return { value, changed: false };
  }
}

function shareSetting(field: FieldDef, value: unknown, people: ReadonlySet<string>): Cleaned {
  if (value === undefined || value === null || value === "") return { changed: false };
  if (field.secret || field.ownAccount || HOW_TO_SHARE[field.input] === "leave_out" || namesSomeone(field, value)) return { changed: true };
  return HOW_TO_SHARE[field.input] === "clean" ? clean(field, value, people) : { value, changed: false };
}

/** Takes the maker's own things out of a finished definition (one `validateDefinition` found nothing wrong with). */
export function makeShared(def: WorkflowDefinition): SharedContent {
  const people = peoplePaths(def);
  const leftOut: SharedContent["leftOut"] = [];
  const nodes = def.nodes.map((node): WorkflowNode => {
    const step = getStep(node.type);
    if (!step) throw new Error(`Unknown step ${node.type}`);
    const config: Record<string, unknown> = {};
    for (const field of step.fields) {
      if (!isFieldShown(field, node.config, step)) continue;
      const { value, changed } = shareSetting(field, node.config[field.key], people);
      if (value !== undefined) config[field.key] = value;
      if (changed) leftOut.push({ nodeId: node.id, field: field.key });
    }
    return { id: node.id, type: node.type, config, ...(node.label ? { label: node.label } : {}), ...(node.ifFails ? { ifFails: node.ifFails } : {}) };
  });
  return { definition: { schemaVersion: def.schemaVersion, nodes, edges: def.edges.map(({ from, to, kind }) => ({ from, to, kind })) }, leftOut };
}

/** A shared workflow as someone's own: in their timezone, playing in their Workflow player when they have one. */
export function copyShared(content: SharedContent, own: { timeZone: string; overlayPlayerId: string | null }): WorkflowDefinition {
  const withPlayer = content.definition.nodes.map((node) => {
    const players = own.overlayPlayerId ? (getStep(node.type)?.fields ?? []).filter((field) => field.input === "overlay_player") : [];
    return { ...node, config: { ...node.config, ...Object.fromEntries(players.map((field) => [field.key, own.overlayPlayerId])) } };
  });
  const def: WorkflowDefinition = { ...content.definition, timeZone: own.timeZone, nodes: withPlayer };
  return def.nodes.reduce((next, node) => startInTimeZone(next, node.id, own.timeZone), def);
}

/** The paid products its steps need. */
export function productsNeeded(def: WorkflowDefinition): StepProduct[] {
  const needed = def.nodes.flatMap((node) => {
    const step: StepDef | undefined = getStep(node.type);
    const product = step && step.kind !== "condition" ? step.requires?.product : undefined;
    return product ? [product] : [];
  });
  return [...new Set(needed)];
}
