import { maskDiscordWebhookUrl } from "@repo/schemas/discord-webhook";
import { getStep } from "./catalog/registry";
import { type FieldDef, isFieldShown, type TriggerDef } from "./catalog/types";
import { type Condition, conditionFields, evaluateCondition } from "./conditions/evaluate";
import type { WorkflowPath } from "./conditions/paths";
import { branchesOf, findNode, isBranching, nextNodeId } from "./definition/graph";
import { type EdgeKind, pathEdgeKind, type WorkflowDefinition, type WorkflowNode } from "./definition/schema";
import { plainSettingText } from "./definition/setting-text";
import { workflowTimeZone } from "./definition/time-zone";
import type { NeutralEvent } from "./events/types";
import { readPath } from "./lib/path";
import { globalScope, resolveTemplate, type TemplateScope, UnknownVariableError } from "./variables/resolve";

/**
 * What a test ("Try it", "Run again") will really do, shown before one that
 * does something to a viewer or the channel: the steps it reaches on this
 * event, in order, each with its settings filled in the way the engine fills
 * them. Wait, End and the checks only steer, so they aren't listed.
 */

/** The tag the engine puts in front of chat text in a test run. */
export const TEST_CHAT_TAG = "[test] ";

export type PreviewDetail = { label: string; value: string };
export type PreviewAction = {
  nodeId: string;
  step: string;
  details: PreviewDetail[];
  /** The ways out that lead here when they aren't known before the run ("Only if: Yes"), outermost first. */
  when: string[];
  /** Why it won't happen: a test leaves it out, or it isn't finished. */
  skipped?: string;
  /** It does something to a viewer or the channel (the catalog's `askBeforeTest`). */
  asksFirst: boolean;
};

const LATER = "(filled in when it runs)";
const PERSON_TOKEN = /^\{\{\s*event\.([A-Za-z0-9_.]+)\.id\s*\}\}$/;

/** A user field ("{{ event.from.id }}") as the person's name in this event; a fixed account by its id. */
function personName(value: string, event: NeutralEvent): string {
  if (/^\d{1,20}$/.test(value.trim())) return `Twitch account ${value.trim()}`;
  if (/^\{\{\s*steps\./.test(value.trim())) return LATER;
  const match = PERSON_TOKEN.exec(value.trim());
  const name = match ? readPath(event.data, `${match[1]}.name`) : undefined;
  return typeof name === "string" && name ? name : "Someone from the event";
}

function fieldText(field: FieldDef, raw: unknown, scope: TemplateScope, event: NeutralEvent): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (field.secret) return typeof raw === "string" ? maskDiscordWebhookUrl(raw) : "(hidden)";
  switch (field.input) {
    case "template": {
      if (typeof raw !== "string") return null;
      try {
        const text = resolveTemplate(raw, scope);
        return field.testTagged ? `${TEST_CHAT_TAG}${text}` : text;
      } catch (error) {
        if (error instanceof UnknownVariableError) return LATER;
        throw error;
      }
    }
    case "user":
      return typeof raw === "string" ? personName(raw, event) : null;
    case "select":
    case "boolean":
    case "choices":
    case "duration_seconds":
    case "text":
    case "number":
      return plainSettingText(field, field.input, raw);
    case "overlay_player":
      return "Your Workflow player";
    case "discord_embed": {
      if (!raw || typeof raw !== "object") return null;
      const title = (raw as { title?: unknown }).title;
      if (typeof title !== "string" || !title) return "An embed";
      try {
        return `An embed: ${resolveTemplate(title, scope)}`;
      } catch (error) {
        if (error instanceof UnknownVariableError) return `An embed: ${LATER}`;
        throw error;
      }
    }
    case "overlay_element":
      return "An element of your overlay";
    case "overlay_text":
      return "Your text element";
    case "overlay_timer":
      return "Your timer";
    case "image":
      return "A picture from your media";
    case "sound":
      return "A sound from your media";
    case "video":
      return "A video from your media";
    default:
      return null;
  }
}

/** Whether a check can only be answered while the workflow runs: it reads an earlier step's value, or a random number. */
function isOpenCheck(condition: Condition): boolean {
  return conditionFields(condition).some((field) => field.startsWith("steps.") || field === "global.random_number");
}

/** The ways out this event can take from a branching step; more than one when that isn't known before the run. */
function possibleWays(node: WorkflowNode, config: Record<string, unknown>, scope: unknown): EdgeKind[] {
  if (node.type === "flow.condition") {
    const when = config.when as Condition;
    if (isOpenCheck(when)) return ["yes", "no"];
    return [evaluateCondition(when, scope) ? "yes" : "no"];
  }
  if (node.type === "flow.choose_path") {
    // The first path that holds is taken: an open one may be passed by, a sure one ends the list.
    const ways: EdgeKind[] = [];
    for (const path of config.paths as WorkflowPath[]) {
      const open = isOpenCheck(path.when);
      if (!open && !evaluateCondition(path.when, scope)) continue;
      ways.push(pathEdgeKind(path.id));
      if (!open) return ways;
    }
    return [...ways, "otherwise"];
  }
  return branchesOf(node).map((branch) => branch.kind);
}

/**
 * The steps this event reaches that do something real, in run order, with
 * their settings filled in. Where the way isn't known before the run (a check
 * on an earlier step's value, a random split, "Wait for something") every way
 * is followed and `when` says which one a step is on.
 */
export function previewTryIt(definition: WorkflowDefinition, trigger: TriggerDef, event: NeutralEvent): PreviewAction[] {
  const timeZone = workflowTimeZone(definition);
  const scope: TemplateScope = { event: event.data, steps: {}, timeZone };
  const checks = { ...scope, ...globalScope({ timeZone }) };
  const actions: PreviewAction[] = [];
  const seen = new Set<string>();

  function follow(id: string | null, when: string[]): void {
    const node = id ? findNode(definition, id) : undefined;
    const step = node ? getStep(node.type) : undefined;
    if (!node || !step || seen.has(node.id)) return;
    seen.add(node.id);
    const base = { nodeId: node.id, step: node.label ?? step.label, when };

    const parsed = step.config.safeParse(node.config);
    if (!parsed.success) {
      actions.push({ ...base, details: [], skipped: "This step isn't finished, so the run stops here.", asksFirst: false });
      return;
    }
    const config = parsed.data as Record<string, unknown>;

    const acts = step.kind === "action" && step.provider !== "flow";
    if (isBranching(node) && !acts) {
      const ways = possibleWays(node, config, checks);
      for (const way of ways) {
        const label = branchesOf(node).find((branch) => branch.kind === way)?.label ?? "";
        follow(nextNodeId(definition, node.id, way), ways.length > 1 ? [...when, `${base.step}: ${label}`] : when);
      }
      return;
    }
    if (acts) {
      const details = step.fields.flatMap((field) => {
        const value = isFieldShown(field, config, step) ? fieldText(field, config[field.key], scope, event) : null;
        return value === null ? [] : [{ label: field.label, value }];
      });
      const skipped = step.skippedInTest;
      actions.push({ ...base, details, ...(skipped ? { skipped } : {}), asksFirst: !skipped && step.askBeforeTest === true });
    }
    follow(nextNodeId(definition, node.id, "next"), when);
    // A step a test leaves out counts as if it worked.
    const failed = branchesOf(node).find((branch) => branch.kind === "failed");
    if (failed && !(acts && step.skippedInTest)) follow(nextNodeId(definition, node.id, failed.kind), [...when, `${base.step}: ${failed.label}`]);
  }

  const triggerNode = definition.nodes.find((node) => node.type === trigger.type);
  if (triggerNode) follow(nextNodeId(definition, triggerNode.id, "next"), []);
  return actions;
}

/** Whether a test asks before it runs: it can reach a step that does something to a viewer or the channel. */
export function asksBeforeTest(actions: readonly PreviewAction[]): boolean {
  return actions.some((action) => action.asksFirst);
}

/** The people in the event whose name the streamer typed: `from` for "from.name", if the trigger has `from.id`. */
export function typedPeople(trigger: TriggerDef, values: Record<string, unknown>): { prefix: string; name: string }[] {
  return Object.entries(values).flatMap(([key, value]) => {
    if (!key.endsWith(".name") || typeof value !== "string" || !value.trim()) return [];
    const prefix = key.slice(0, -5);
    const hasId = trigger.outputs.some((output) => output.key === `${prefix}.id` && output.person);
    return hasId ? [{ prefix, name: value.trim() }] : [];
  });
}

/** The event with a real Twitch account in place of a typed name: its id, username and display name. */
export function withTwitchUser(event: NeutralEvent, prefix: string, user: { id: string; login: string; name: string }): NeutralEvent {
  const data = structuredClone(event.data) as Record<string, unknown>;
  const holder = readPath(data, prefix);
  if (holder && typeof holder === "object") Object.assign(holder, user);
  return { ...event, data } as NeutralEvent;
}
