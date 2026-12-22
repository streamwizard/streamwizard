import { maskDiscordWebhookUrl } from "@repo/schemas/discord-webhook";
import { formatSeconds } from "./catalog/flow";
import { getStep } from "./catalog/registry";
import { type FieldDef, isFieldShown, type TriggerDef } from "./catalog/types";
import { evaluateCondition, type Condition } from "./conditions/evaluate";
import { choosePath, type WorkflowPath } from "./conditions/paths";
import { pickRandomPath, type RandomPath } from "./conditions/random-split";
import { findNode, nextNodeId } from "./definition/graph";
import type { WorkflowDefinition } from "./definition/schema";
import type { NeutralEvent } from "./events/types";
import { readPath } from "./lib/path";
import { globalScope, resolveTemplate, type TemplateScope, UnknownVariableError } from "./variables/resolve";

/**
 * What a "Try it" will really do, shown before the first test of a session:
 * the steps it reaches on this event, in order, each with its settings filled
 * in the way the engine fills them. Only steps that change something on
 * Twitch or the overlay are listed; Wait, End and the checks only steer.
 */

/** The tag the engine puts in front of chat text in a test run. */
export const TEST_CHAT_TAG = "[test] ";

export type PreviewDetail = { label: string; value: string };
export type PreviewAction = { nodeId: string; step: string; details: PreviewDetail[] };

const LATER = "(filled in when it runs)";
const PERSON_TOKEN = /^\{\{\s*event\.([A-Za-z0-9_.]+)\.id\s*\}\}$/;

/** A user field ("{{ event.from.id }}") as the person's name in this event; a fixed account by its id. */
function personName(value: string, event: NeutralEvent): string {
  if (/^\d{1,20}$/.test(value.trim())) return `Twitch account ${value.trim()}`;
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
      return field.options?.find((o) => o.value === raw)?.label ?? String(raw);
    case "boolean":
      return raw === true ? "Yes" : "No";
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
    case "choices":
      return Array.isArray(raw) ? raw.join(", ") : null;
    case "duration_seconds":
      return typeof raw === "number" ? formatSeconds(raw) : null;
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
    case "text":
    case "number":
      return String(raw);
    default:
      return null;
  }
}

/** The steps this event reaches that do something real, in run order, with their settings filled in. */
export function previewTryIt(definition: WorkflowDefinition, trigger: TriggerDef, event: NeutralEvent): PreviewAction[] {
  const scope: TemplateScope = { event: event.data, steps: {} };
  const triggerNode = definition.nodes.find((node) => node.type === trigger.type);
  const actions: PreviewAction[] = [];
  const seen = new Set<string>();
  let id = triggerNode ? nextNodeId(definition, triggerNode.id, "next") : null;

  while (id && !seen.has(id)) {
    seen.add(id);
    const node = findNode(definition, id);
    const step = node ? getStep(node.type) : undefined;
    if (!node || !step) break;
    const parsed = step.config.safeParse(node.config);
    if (!parsed.success) break;
    const config = parsed.data as Record<string, unknown>;

    if (node.type === "flow.condition") {
      id = nextNodeId(definition, id, evaluateCondition(config.when as Condition, { ...scope, ...globalScope() }) ? "yes" : "no");
      continue;
    }
    if (node.type === "flow.wait_for") {
      // The preview can't know if it will happen; it shows the run where it does.
      id = nextNodeId(definition, id, "yes");
      continue;
    }
    if (node.type === "flow.random_split") {
      // The real run draws its own path; the preview shows one possible draw.
      id = nextNodeId(definition, id, pickRandomPath(config.paths as RandomPath[], Math.random()).kind);
      continue;
    }
    if (node.type === "flow.choose_path") {
      id = nextNodeId(definition, id, choosePath(config.paths as WorkflowPath[], { ...scope, ...globalScope() }).kind);
      continue;
    }
    if (step.provider !== "flow") {
      const details = step.fields.flatMap((field) => {
        const value = isFieldShown(field, config) ? fieldText(field, config[field.key], scope, event) : null;
        return value === null ? [] : [{ label: field.label, value }];
      });
      actions.push({ nodeId: node.id, step: node.label ?? step.label, details });
    }
    if (node.type === "flow.end") break;
    id = nextNodeId(definition, id, "next");
  }
  return actions;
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
