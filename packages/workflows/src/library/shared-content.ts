import { toDiscordEmoji } from "@repo/schemas/discord-emoji";
import { z } from "zod";
import { type DiscordButton, readPing } from "../catalog/discord-fields";
import type { DiscordPollAnswer } from "../catalog/discord-polls";
import { getStep, productsFor } from "../catalog/registry";
import { type FieldDef, type FieldInput, isFieldShown, type StepProduct } from "../catalog/types";
import type { Audience } from "../audience/schema";
import type { Condition } from "../conditions/evaluate";
import { type WorkflowDefinition, WorkflowDefinitionSchema, type WorkflowNode } from "../definition/schema";
import { startInTimeZone } from "../definition/time-zone";
import { listVariables } from "../definition/variables";
import { onlyValuePath, templatePaths } from "../variables/resolve";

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
  number: "share",
  boolean: "share",
  select: "share",
  duration_seconds: "share",
  cooldown: "share",
  random_paths: "share",
  choices: "share",
  button_look: "share",
  user: "clean",
  condition: "clean",
  paths: "clean",
  audience: "clean",
  discord_embed: "clean",
  // The name of a saved value ("Death count"), never what it holds.
  state_key: "share",
  viewer_state_key: "share",
  text: "share",
  template: "share",
  schedule: "clean",
  discord_buttons: "clean",
  discord_channel: "clean",
  discord_user: "clean",
  discord_message: "clean",
  discord_poll: "clean",
  discord_answers: "clean",
  discord_ping: "clean",
  discord_server: "leave_out",
  discord_role: "leave_out",
  discord_forum: "leave_out",
  discord_voice: "leave_out",
  discord_tags: "leave_out",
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

/** The values in this workflow that hold someone's name or id, or name something of the maker's own (their server, a channel, a role). */
function privatePaths(def: WorkflowDefinition): Set<string> {
  const paths = new Set<string>();
  for (const variable of listVariables(def)) {
    if (variable.ownAccount || variable.namesPerson) paths.add(variable.path);
    if (!variable.person && !variable.discordPerson) continue;
    const prefix = variable.path.replace(/id$/, "");
    for (const key of ["id", "name", "login"]) paths.add(`${prefix}${key}`);
  }
  return paths;
}

/** A check without the names it compares with. The check itself stays, to be filled in. */
function withoutNames(condition: Condition, hidden: ReadonlySet<string>): { condition: Condition; changed: boolean } {
  if ("field" in condition) {
    if (!hidden.has(condition.field) || condition.value === undefined) return { condition, changed: false };
    return { condition: { field: condition.field, op: condition.op }, changed: true };
  }
  if ("not" in condition) {
    const inner = withoutNames(condition.not, hidden);
    return { condition: { not: inner.condition }, changed: inner.changed };
  }
  const group = "all" in condition ? condition.all : condition.any;
  const children = group.map((child) => withoutNames(child, hidden));
  const next = children.map((child) => child.condition);
  return { condition: "all" in condition ? { all: next } : { any: next }, changed: children.some((child) => child.changed) };
}

/** Pictures in a Discord embed come from the maker's own media. */
const EMBED_PICTURES = ["authorIconUrl", "thumbnailUrl", "imageUrl"] as const;

/**
 * A channel, role, person or command of the maker's Discord server, the way a
 * text names one: <#…>, <@&…>, <@…>, </vote:…>, or a link to a channel,
 * message or event there, with or without https.
 */
const DISCORD_REFERENCE = /<(?:#|@[&!]?|\/[^:<>]+:)\d{17,20}>|(?:https?:\/\/)?(?:\w{1,20}\.)?discord(?:app)?\.com\/(?:channels|events)\/[\w@/-]+/gi;

/** Any setting with texts in it, without the Discord references those texts hold. */
function withoutReferences<T>(value: T): { value: T; changed: boolean } {
  let changed = false;
  const walk = (part: unknown): unknown => {
    if (typeof part === "string") {
      const text = part.replace(DISCORD_REFERENCE, "");
      if (text !== part) changed = true;
      return text;
    }
    if (Array.isArray(part)) return part.map(walk);
    if (part && typeof part === "object") return Object.fromEntries(Object.entries(part).map(([key, child]) => [key, walk(child)]));
    return part;
  };
  return { value: walk(value) as T, changed };
}

function clean(field: FieldDef, value: unknown, hidden: ReadonlySet<string>): Cleaned {
  switch (field.input) {
    case "condition": {
      const { condition, changed } = withoutNames(value as Condition, hidden);
      return { value: condition, changed };
    }
    case "paths": {
      const paths = (value as { when: Condition }[]).map((path) => ({ path, ...withoutNames(path.when, hidden) }));
      return { value: paths.map(({ path, condition }) => ({ ...path, when: condition })), changed: paths.some((p) => p.changed) };
    }
    case "audience": {
      const audience = value as Audience;
      return { value: { ...audience, allowUsers: [], blockUsers: [] }, changed: audience.allowUsers.length + audience.blockUsers.length > 0 };
    }
    case "discord_embed": {
      if (!value) return { value, changed: false };
      const embed = value as Record<string, unknown>;
      // A photo an earlier step takes is of whoever runs it.
      const own = EMBED_PICTURES.filter((key) => embed[key] && onlyValuePath(String(embed[key])) === null);
      const pictures = Object.fromEntries(own.map((key) => [key, ""]));
      return { value: { ...embed, ...pictures }, changed: own.length > 0 };
    }
    case "discord_buttons":
      // An id is never shown, so nobody would see what the maker's says.
      return { value: (value as DiscordButton[]).map((button, i) => ({ ...button, id: `b${i + 1}` })), changed: false };
    case "discord_answers": {
      // An emoji of a server is the maker's own.
      const answers = value as DiscordPollAnswer[];
      const isOwn = (emoji: string) => toDiscordEmoji(emoji).id !== undefined;
      return { value: answers.map((answer) => (isOwn(answer.emoji) ? { ...answer, emoji: "" } : answer)), changed: answers.some(({ emoji }) => isOwn(emoji)) };
    }
    case "discord_channel":
    case "discord_user":
    case "discord_message":
    case "discord_poll":
      // A value of the workflow works for anyone. An id is the maker's own.
      return onlyValuePath(String(value)) === null ? { changed: true } : { value, changed: false };
    case "discord_ping": {
      const kind = readPing(String(value))?.kind;
      // A role is the maker's own.
      return kind === "everyone" || kind === "here" || kind === "member" ? { value, changed: false } : { changed: true };
    }
    case "schedule":
      // Whoever uses it gets their own timezone (copyShared); the maker's says where they live.
      return { value: { ...(value as object), timeZone: "UTC" }, changed: false };
    default:
      return { value, changed: false };
  }
}

function shareSetting(field: FieldDef, value: unknown, hidden: ReadonlySet<string>): Cleaned {
  if (value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0)) return { changed: false };
  if (field.secret || field.ownAccount || HOW_TO_SHARE[field.input] === "leave_out" || namesSomeone(field, value)) return { changed: true };
  const kept = HOW_TO_SHARE[field.input] === "clean" ? clean(field, value, hidden) : { value, changed: false };
  // Any setting can hold a text: a check, the name of a path, an answer of a poll.
  const bare = withoutReferences(kept.value);
  return { value: bare.value, changed: kept.changed || bare.changed };
}

/** Takes the maker's own things out of a finished definition (one `validateDefinition` found nothing wrong with). */
export function makeShared(def: WorkflowDefinition): SharedContent {
  const hidden = privatePaths(def);
  const leftOut: SharedContent["leftOut"] = [];
  const nodes = def.nodes.map((node): WorkflowNode => {
    const step = getStep(node.type);
    if (!step) throw new Error(`Unknown step ${node.type}`);
    const config: Record<string, unknown> = {};
    for (const field of step.fields) {
      if (!isFieldShown(field, node.config, step)) continue;
      const { value, changed } = shareSetting(field, node.config[field.key], hidden);
      if (value !== undefined) config[field.key] = value;
      if (changed) leftOut.push({ nodeId: node.id, field: field.key });
    }
    const label = node.label && withoutReferences(node.label).value.trim();
    return { id: node.id, type: node.type, config, ...(label ? { label } : {}), ...(node.ifFails ? { ifFails: node.ifFails } : {}) };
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

/** The products its steps need. */
export function productsNeeded(def: WorkflowDefinition): StepProduct[] {
  const needed = def.nodes.flatMap((node) => {
    const step = getStep(node.type);
    return step ? productsFor(step, node.config) : [];
  });
  return [...new Set(needed)];
}
