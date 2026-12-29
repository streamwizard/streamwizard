import { BUTTON_COLORS, BUTTON_ICONS, type ButtonLook } from "../catalog/button";
import { valueName } from "../catalog/state";
import { AUDIENCE_ROLE_LABELS, type Audience, type Cooldown } from "../audience/schema";
import type { DiscordEmbedConfig } from "../catalog/discord";
import { type DiscordButton, readPing } from "../catalog/discord-fields";
import { type DiscordPollAnswer, pollAnswerText } from "../catalog/discord-polls";
import { formatSeconds } from "../catalog/flow";
import { getStep } from "../catalog/registry";
import { type FieldDef, isFieldShown, type StepDef } from "../catalog/types";
import type { Condition, ConditionLeaf } from "../conditions/evaluate";
import { opLabel } from "../conditions/labels";
import { pathShares } from "../conditions/random-split";
import { branchesOf, END_STEP, findNode, nextNodeId } from "../definition/graph";
import type { WorkflowDefinition, WorkflowNode } from "../definition/schema";
import { plainSettingText } from "../definition/setting-text";
import { listVariables, type WorkflowVariable } from "../definition/variables";
import { describeSchedule, type Schedule } from "../schedule/schedule";
import { replaceValues } from "../variables/resolve";
import type { SharedContent } from "./shared-content";

/**
 * A shared workflow in plain words, step by step with every setting it has:
 * what the maker sees before sharing, what an admin approves and what the
 * library shows. All three read the same outline, so nothing is shared that
 * nobody saw (outline.test.ts checks every text comes back in it).
 */

export type OutlineSetting = { label: string; value: string };
export type OutlineBranch = { label: string; steps: OutlineStep[] };
export type OutlineStep = {
  id: string;
  /** lucide-react icon name. */
  icon: string;
  /** The catalog's name for the step ("Send a chat message"). */
  label: string;
  /** The maker's own name for it. */
  name: string | null;
  isTrigger: boolean;
  settings: OutlineSetting[];
  /** What whoever uses it fills in, by the setting's name ("Reward"). */
  toFillIn: string[];
  /** The ways out of a step that splits the flow; empty for the others. */
  branches: OutlineBranch[];
};

type Names = Map<string, WorkflowVariable>;

/** "Coffee, blue". */
function buttonLookText({ icon, color }: ButtonLook): string {
  const label = (list: readonly { value: string; label: string }[], value: string) => list.find((item) => item.value === value)?.label ?? value;
  return `${label(BUTTON_ICONS, icon)}, ${label(BUTTON_COLORS, color).toLowerCase()}`;
}

/** Texts with each value (@) as its name: "Thanks, [Raider's name]!". */
function withNames(text: string, names: Names): string {
  return replaceValues(text, (path, fallback) => `[${names.get(path)?.label ?? "a value"}${fallback ? `, or "${fallback}"` : ""}]`);
}

function checkText(leaf: ConditionLeaf, names: Names): string {
  const variable = names.get(leaf.field);
  const subject = `${variable?.label ?? "A value"} ${opLabel(leaf.op, variable)}`;
  if (leaf.op === "exists" || leaf.op === "not_exists") return subject;
  if (leaf.value === undefined) return `${subject} (your choice)`;
  const values = (Array.isArray(leaf.value) ? leaf.value : [leaf.value]).map((value) => {
    if (typeof value === "boolean") return value ? "Yes" : "No";
    return variable?.options?.find((option) => option.value === String(value))?.label ?? String(value);
  });
  return `${subject} ${values.join(", ")}`;
}

function conditionText(condition: Condition, names: Names): string {
  if ("field" in condition) return checkText(condition, names);
  if ("not" in condition) return `not (${conditionText(condition.not, names)})`;
  const [children, word] = "all" in condition ? [condition.all, " and "] : [condition.any, " or "];
  return children.map((child) => ("field" in child || children.length === 1 ? conditionText(child, names) : `(${conditionText(child, names)})`)).join(word);
}

function audienceText(audience: Audience): string {
  const roles = audience.roles.map((role) => {
    const label = AUDIENCE_ROLE_LABELS[role];
    if (role === "subscriber") {
      const rules = [audience.minSubTier !== "1" ? `tier ${audience.minSubTier} and up` : "", audience.minSubMonths > 0 ? `${audience.minSubMonths} months or more` : ""].filter(Boolean);
      return rules.length > 0 ? `${label} (${rules.join(", ")})` : label;
    }
    return role === "follower" && audience.minFollowDays > 0 ? `${label} (${audience.minFollowDays} days or more)` : label;
  });
  return `${roles.join(", ")}${audience.allowSharedChat ? ", also from a shared chat" : ""}`;
}

function cooldownText(cooldown: Cooldown): string | null {
  const parts = [
    cooldown.globalSeconds > 0 ? `${formatSeconds(cooldown.globalSeconds)} for everyone` : "",
    cooldown.userSeconds > 0 ? `${formatSeconds(cooldown.userSeconds)} per person` : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : null;
}

function embedText(embed: DiscordEmbedConfig, names: Names): string {
  const lines: [string, string][] = [
    ["Title", embed.title],
    ["Link", embed.url],
    ["Text", embed.description],
    ["Author", embed.authorName],
    ...embed.fields.map((field): [string, string] => [field.name || "Field", field.value]),
    ["Footer", embed.footer],
    ["Color", embed.color],
  ];
  return lines.flatMap(([label, text]) => (text ? [`${withNames(label, names)}: ${withNames(text, names)}`] : [])).join("\n");
}

/** A Discord person, channel or message picked from the workflow: what it is, not the id it holds. */
function pickedText(value: string, names: Names): string {
  return replaceValues(value, (path) => {
    const variable = names.get(path);
    if (variable?.discordMessage) return `The message from "${variable.source}"`;
    return variable?.discordPerson ?? variable?.discordChannel ?? variable?.label ?? "a value";
  });
}

function pingText(setting: string, names: Names): string | null {
  const ping = readPing(setting);
  if (ping?.kind === "member") return pickedText(ping.value, names);
  return ping?.kind === "everyone" || ping?.kind === "here" ? `@${ping.kind}` : null;
}

function settingText(field: FieldDef, raw: unknown, names: Names): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  switch (field.input) {
    case "text":
    case "number":
    case "boolean":
    case "select":
    case "duration_seconds":
    case "choices":
      return plainSettingText(field, field.input, raw);
    case "state_key":
    case "viewer_state_key":
      return valueName(String(raw));
    case "template":
      return withNames(String(raw), names);
    case "user":
      // The value is a Twitch id; say who it is ("Raider").
      return replaceValues(String(raw), (path) => names.get(path)?.person ?? names.get(path)?.label ?? "a value");
    case "condition":
      return conditionText(raw as Condition, names);
    case "paths":
      return (raw as { name: string; when: Condition }[]).map((path) => `${path.name}: ${conditionText(path.when, names)}`).join("\n");
    case "random_paths": {
      const paths = raw as { name: string; weight: number }[];
      const shares = pathShares(paths);
      return paths.map((path, i) => `${path.name} ${shares[i]}%`).join(", ");
    }
    case "audience":
      return audienceText(raw as Audience);
    case "cooldown":
      return cooldownText(raw as Cooldown);
    case "button_look":
      return buttonLookText(raw as ButtonLook);
    case "schedule":
      return describeSchedule(raw as Schedule);
    case "discord_embed":
      return embedText(raw as DiscordEmbedConfig, names);
    case "discord_user":
    case "discord_channel":
    case "discord_message":
    case "discord_poll":
      return pickedText(String(raw), names);
    case "discord_ping":
      return pingText(String(raw), names);
    case "discord_buttons":
      return (raw as DiscordButton[]).map((button) => `${withNames(button.label, names)} (button name: ${button.name})`).join("\n") || null;
    case "discord_answers":
      return (raw as DiscordPollAnswer[]).map(pollAnswerText).join("\n");
    // The maker's own things, never in a shared workflow.
    case "reward":
    case "image":
    case "sound":
    case "video":
    case "overlay_player":
    case "overlay_element":
    case "overlay_text":
    case "overlay_timer":
    case "discord_server":
    case "discord_role":
    case "discord_forum":
    case "discord_voice":
    case "discord_tags":
      return null;
  }
}

/** What is left to fill in, in words: a setting's own name, or which part of it when the rest is there (`value`). */
function leftOutLabel(field: FieldDef, value: unknown): string {
  if (field.input === "audience") return "People to always allow or never allow";
  if (field.input === "discord_embed") return "Pictures, channels and people in the embed";
  if (value !== undefined && (field.input === "text" || field.input === "template" || field.input === "discord_buttons")) return `Channels and people in "${field.label}"`;
  if (field.input === "condition" || field.input === "paths") return "The names it checks for";
  return field.label;
}

function outlineStep(node: WorkflowNode, step: StepDef, content: SharedContent, names: Names): Omit<OutlineStep, "branches"> {
  const missing = new Set(content.leftOut.filter((item) => item.nodeId === node.id).map((item) => item.field));
  return {
    id: node.id,
    icon: step.icon,
    label: step.label,
    name: node.label ?? null,
    isTrigger: step.kind === "trigger",
    settings: [
      ...step.fields.flatMap((field) => {
        const value = isFieldShown(field, node.config, step) ? settingText(field, node.config[field.key], names) : null;
        return value === null ? [] : [{ label: field.label, value }];
      }),
      ...(node.ifFails === "go_on" ? [{ label: "If this step fails", value: "Go on with the next step" }] : []),
    ],
    toFillIn: step.fields.filter((field) => missing.has(field.key)).map((field) => leftOutLabel(field, node.config[field.key])),
  };
}

/** The steps from the trigger down. A step that splits the flow is the last of its list and holds the rest in `branches`. */
export function outlineOf(content: SharedContent): OutlineStep[] {
  const { definition } = content;
  const names: Names = new Map(listVariables(definition).map((variable) => [variable.path, variable]));
  const seen = new Set<string>();

  function follow(id: string | null): OutlineStep[] {
    const node = id ? findNode(definition, id) : undefined;
    const step = node ? getStep(node.type) : undefined;
    if (!node || !step || node.type === END_STEP || seen.has(node.id)) return [];
    seen.add(node.id);
    const ways = branchesOf(node);
    const splits = ways.some((way) => way.kind !== "next");
    const branches = splits ? ways.map((way) => ({ label: way.label ?? "", steps: follow(nextNodeId(definition, node.id, way.kind)) })) : [];
    return [{ ...outlineStep(node, step, content, names), branches }, ...(splits ? [] : follow(nextNodeId(definition, node.id, "next")))];
  }

  const trigger: WorkflowDefinition["nodes"][number] | undefined = definition.nodes.find((node) => getStep(node.type)?.kind === "trigger");
  return follow(trigger?.id ?? null);
}

/** Every step of an outline in one list, the branches' steps included. */
export function allSteps(steps: readonly OutlineStep[]): OutlineStep[] {
  return steps.flatMap((step) => [step, ...step.branches.flatMap((branch) => allSteps(branch.steps))]);
}
