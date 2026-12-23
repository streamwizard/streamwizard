import type { z } from "zod";
import type { TwitchScope } from "@repo/schemas/twitch-scopes";
import type { EdgeKind } from "../definition/schema";
import type { NeutralEvent, NeutralEventType } from "../events/types";

/**
 * What a step *is*: everything the dashboard needs to show and configure it,
 * and everything the server needs to validate it. Client-safe: no server
 * imports. What a step *does* lives in the engine's handler for the same type.
 */

export type StepProvider = "twitch" | "overlay" | "obs" | "camera" | "discord" | "flow";
/** The paid products a step can need, with the name the streamer knows them by. */
export const STEP_PRODUCTS = { cloud_obs: "Cloud OBS" } as const;
export type StepProduct = keyof typeof STEP_PRODUCTS;

export type StepKind = "trigger" | "condition" | "action";

/** How the settings panel renders one config key. */
export type FieldInput =
  | "text"
  | "template" // text with variable chips; checked against the variables in scope on save
  | "user" // picks a person from the event (an output with `person`), stored as "{{ event.from.id }}"; checked like a template
  | "number"
  | "boolean"
  | "select"
  | "duration_seconds"
  | "condition"
  | "audience" // "Who can use this?" (audience/schema.ts)
  | "cooldown" // global and per-user cooldown seconds
  | "overlay_element" // any element of the streamer's overlays but a Workflow player
  | "overlay_text" // a Text element
  | "overlay_timer" // a Timer element
  | "overlay_player" // picks a Workflow player overlay element (overlay_items.id)
  | "reward" // picks one of the channel's channel point rewards
  | "paths" // "Choose a path": named paths, each with a condition; checked like "condition"
  | "random_paths" // "Random split": named paths with weights
  | "image" // a picture from the streamer's media library, stored as its CDN link
  | "sound" // a sound from the streamer's media library, stored as its CDN link
  | "video" // a video from the streamer's media library, stored as its CDN link
  | "discord_embed" // "Post to Discord": an optional embed, every text a template (catalog/discord.ts)
  | "schedule" // "On a schedule": days, time and timezone in one value (schedule/schedule.ts)
  | "choices"; // a short list of plain-text answers (poll choices, prediction outcomes); FieldDef min/max is the count

export type FieldDef = {
  key: string;
  label: string;
  input: FieldInput;
  help?: string;
  placeholder?: string;
  /** Hidden behind "More options". */
  advanced?: boolean;
  options?: readonly { value: string; label: string }[];
  /** A reward picker that lists only rewards StreamWizard made (the ones workflows may change), with a button to make one. */
  streamwizardRewards?: boolean;
  /** Holds a secret (a webhook URL's token): never shown back in full, and the panel's box hides it. */
  secret?: boolean;
  /** Only means something on this streamer's own account (a scene's name in their OBS): left out of a shared workflow. */
  ownAccount?: boolean;
  /** Text the engine prefixes with "[test] " in a Try it run (chat it posts); the Try it preview shows the same. */
  testTagged?: boolean;
  /** A template field holding a Twitch channel name or category: the panel checks typed text against Twitch and suggests matches. */
  twitchLookup?: "channel" | "category";
  /** Lowest and highest value a number or duration field accepts. */
  min?: number;
  max?: number;
  /** Shown only while another setting has one of these values ("How much time?" only for adding or taking off). */
  showWhen?: { key: string; in: readonly string[] };
};

type FieldSchema = { safeParse(value: unknown): { success: boolean; data?: unknown } };

/** What a step's schema fills in for a setting left unset ("90 days"), or undefined when it has no default. */
export function fieldDefault(step: Pick<StepDef, "config"> | undefined, key: string): unknown {
  const shape = (step?.config as { shape?: Record<string, FieldSchema> } | undefined)?.shape;
  const parsed = shape?.[key]?.safeParse(undefined);
  return parsed?.success ? parsed.data : undefined;
}

/** Whether a field counts with these settings: without `showWhen` always. A setting left unset counts as its default. */
export function isFieldShown(field: FieldDef, config: Record<string, unknown>, step?: Pick<StepDef, "config">): boolean {
  if (!field.showWhen) return true;
  const { key } = field.showWhen;
  return field.showWhen.in.includes(String(config[key] ?? fieldDefault(step, key) ?? ""));
}

/** A value later steps can insert as a chip. */
export type OutputDef = {
  /** Path under `event.` (triggers) or `steps.<nodeId>.` (actions). */
  key: string;
  label: string;
  type: "string" | "number" | "boolean";
  /** Set on a Twitch user id: who it is, as a noun without "the" ("Raider"), so "user" fields can offer it as "The raider". */
  person?: string;
  /**
   * Left out of the value pickers (@ list, condition values): a username that
   * only differs from the display name in case, an id nobody reads. Still valid
   * in templates and conditions, so workflows that use it keep working.
   */
  hidden?: boolean;
  /** A fixed set of values ("1", "2", "3" for a tier): pickers show a dropdown instead of a text box. */
  options?: readonly { value: string; label: string }[];
  /** A text that is a time of day ("20:00"): checks can ask whether it's before or after another. */
  format?: "time";
};

type StepBase<C extends z.ZodType> = {
  /** `${provider}.${name}`, stable: stored in every definition. */
  type: string;
  provider: StepProvider;
  /** The step list's sub-heading within its provider ("Chat", "Moderation"). Steps without one sit at the top. */
  category?: string;
  label: string;
  /** lucide-react icon name. */
  icon: string;
  help: string;
  config: C;
  fields: readonly FieldDef[];
  /** One line on the node card, in plain words. Method syntax so defs with specific configs fit StepDef. */
  summary(config: z.infer<C>): string;
  /** Short text after "When" on a trigger's card ("When !hype"). Undefined shows just "When". */
  whenText?(config: z.infer<C>): string | undefined;
  /** Only works when one of these events started the run ("Delete the chat message"). */
  onlyWith?: readonly NeutralEventType[];
  /** Not offered in the picker (internal and test steps). */
  hidden?: boolean;
  /** The settings a new step starts with, when its branches depend on them ("Choose a path" starts with one path). */
  initialConfig?: Record<string, unknown>;
  /**
   * The ways out of a step that branches by its settings, in canvas order. Reads
   * the raw stored config, which may be half filled in. Without it: `next`, or
   * Yes and No for a condition (graph.ts `branchesOf`).
   */
  branches?(config: Record<string, unknown>): readonly StepBranch[];
};

export type StepBranch = { kind: EdgeKind; label: string | null };

export type TriggerDef<C extends z.ZodType = z.ZodType> = StepBase<C> & {
  kind: "trigger";
  /**
   * `scopes`: what the token needs before Twitch sends this event at all (its EventSub subscription's scope).
   * `product`: a paid product the streamer needs besides their workflow plan.
   */
  requires?: { scopes?: readonly TwitchScope[]; product?: StepProduct };
  event: NeutralEventType;
  outputs: readonly OutputDef[];
  /** Used by "Try it" and by the catalog tests. */
  sample: NeutralEvent;
};

export type ConditionDef<C extends z.ZodType = z.ZodType> = StepBase<C> & {
  kind: "condition";
};

export type ActionDef<C extends z.ZodType = z.ZodType> = StepBase<C> & {
  kind: "action";
  outputs?: readonly OutputDef[];
  /** `product`: a paid product the streamer needs besides their workflow plan. */
  requires?: { scopes?: readonly TwitchScope[]; product?: StepProduct };
  /** Config keys that point at an overlay element; saved to workflow_resource_refs. */
  overlayItemKeys?: readonly string[];
  /** It does something to a viewer or the channel (a ban, a raid, an ad), not just a message or a clip: a test asks first. */
  askBeforeTest?: true;
  /** A test run leaves this step out; the reason the history and the preview show. */
  skippedInTest?: string;
};

export type StepDef = TriggerDef | ConditionDef | ActionDef;

export function defineTrigger<C extends z.ZodType>(def: TriggerDef<C>): TriggerDef<C> {
  return def;
}

export function defineCondition<C extends z.ZodType>(def: ConditionDef<C>): ConditionDef<C> {
  return def;
}

export function defineAction<C extends z.ZodType>(def: ActionDef<C>): ActionDef<C> {
  return def;
}
