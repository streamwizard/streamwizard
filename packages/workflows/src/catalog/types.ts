import type { z } from "zod";
import type { TwitchScope } from "@repo/schemas/twitch-scopes";
import type { EdgeKind } from "../definition/schema";
import type { NeutralEvent, NeutralEventType } from "../events/types";

/**
 * What a step *is*: everything the dashboard needs to show and configure it,
 * and everything the server needs to validate it. Client-safe: no server
 * imports. What a step *does* lives in the engine's handler for the same type.
 */

export type StepProvider = "twitch" | "overlay" | "obs" | "camera" | "discord" | "flow" | "state" | "command" | "quote" | "timer" | "queue" | "button" | "phone";
/**
 * The products a step can need, with the name the streamer knows them by. It
 * is read after "comes with" and "needs". Nobody can buy the Discord bot: an
 * account is invited, and the name says so wherever the step is shown.
 */
export const STEP_PRODUCTS = { cloud_obs: "Cloud OBS", discord_bot: "the Discord bot (invite only)" } as const;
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
  | "discord_embed" // an optional embed under a Discord message, every text a template (catalog/discord.ts)
  | "discord_server" // one of the streamer's Discord servers, stored as its id; "" is all of them, or the only one
  | "discord_channel" // a text or announcement channel of their servers, stored as its id, or a channel or thread of the workflow (an output with `discordChannel`) as "{{ … }}"
  | "discord_forum" // a forum channel of their servers, stored as its id
  | "discord_voice" // a voice or stage channel of their servers, stored as its id
  | "discord_tags" // tags of the forum picked in the step's `channelId`, stored as a list of their ids
  | "discord_role" // a role of their servers, stored as its id
  | "discord_user" // a member of their server: an output with `discordPerson` as "{{ event.member.id }}", or a Discord account's id
  | "discord_message" // a message this workflow sent: an output with `discordMessage` as "{{ steps.n2.messageId }}"
  | "discord_poll" // a Discord poll this workflow started: an output with `discordPoll`
  | "discord_answers" // the answers of a Discord poll, each with an emoji (catalog/discord-polls.ts); FieldDef min/max is the count
  | "discord_ping" // who a Discord message pings (catalog/discord-fields.ts `readPing`)
  | "discord_buttons" // the buttons under a Discord message (catalog/discord-fields.ts)
  | "schedule" // "On a schedule": days, time and timezone in one value (schedule/schedule.ts)
  | "button_look" // the picture and color of a button in the phone app (catalog/button.ts)
  | "choices" // a short list of plain-text answers (poll choices, prediction outcomes); FieldDef min/max is the count
  | "state_key" // one of the streamer's channel values (user_states), or a new name (catalog/state.ts)
  | "viewer_state_key"; // one of the viewer values the streamer defined (viewer_state_definitions)

/** Counts only while another setting has one of these values. */
export type ShowWhen = { key: string; in: readonly string[] };

/**
 * One choice of a "select" field. `product`: it only works with this product, like the step's own `requires`.
 * `forKind`: only offered while the step's saved value is one of these kinds (fieldFor in catalog/state.ts).
 */
export type FieldOption = { value: string; label: string; product?: StepProduct; forKind?: readonly OutputDef["type"][] };

export type FieldDef = {
  key: string;
  label: string;
  input: FieldInput;
  help?: string;
  placeholder?: string;
  /** Hidden behind "More options". */
  advanced?: boolean;
  options?: readonly FieldOption[];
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
  /** A role the bot puts on or takes off, so the picker only offers the ones it may (whyRoleNotAllowed). Without it any role will do. */
  assignable?: boolean;
  /** A template field that needs one number: a number box, or one value that gives it. `min` is how low the box's minus button goes. */
  oneNumber?: boolean;
  /** `oneNumber` while the step's saved value is a number, and free text otherwise (fieldFor in catalog/state.ts). */
  numberForNumbers?: boolean;
  /** A person picker that, left empty, means the person who starts the workflow (startingPerson), shown by who they are ("The raider"). */
  emptyIsStarter?: boolean;
  /** A saved value picker that can make a new value too (steps that write one). */
  canCreate?: boolean;
  /** A saved value picker that lists only numbers (a leaderboard). */
  onlyNumbers?: boolean;
  /** Lowest and highest value a number or duration field accepts. */
  min?: number;
  max?: number;
  /** Shown only while another setting has one of these values ("How much time?" only for adding or taking off). */
  showWhen?: ShowWhen;
  /** Shown only while the channel picked in this other setting is an announcement channel. The builder decides it: only Discord knows. */
  inAnnouncementsOnly?: string;
  /** Filled in once the step knows its own outputs, so its text can use them too: the caption of a clip has the clip's title. The handler does that. */
  ownValues?: boolean;
  /** A setting something else took over: shown only in workflows that still have it, so those keep working. */
  onlyIfSet?: true;
  /** Settings that belong to what is picked here (the tags of a forum): the builder empties them when this one changes. */
  clears?: readonly string[];
};

type FieldSchema = { safeParse(value: unknown): { success: boolean; data?: unknown } };

/** What a step's schema fills in for a setting left unset ("90 days"), or undefined when it has no default. */
export function fieldDefault(step: Pick<StepDef, "config"> | undefined, key: string): unknown {
  const shape = (step?.config as { shape?: Record<string, FieldSchema> } | undefined)?.shape;
  const parsed = shape?.[key]?.safeParse(undefined);
  return parsed?.success ? parsed.data : undefined;
}

/** Whether a field (or an output) counts with these settings: without `showWhen` or `onlyIfSet` always. A setting left unset counts as its default. */
export function isFieldShown(field: { key: string; showWhen?: ShowWhen; onlyIfSet?: true }, config: Record<string, unknown>, step?: Pick<StepDef, "config">): boolean {
  if (field.onlyIfSet && config[field.key] === undefined) return false;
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
   * Set on a Discord user id: who it is, worded like `person` ("Member"), for
   * "discord_user" fields. Never next to `person`: the two are different
   * accounts, and an id of one means nothing on the other.
   */
  discordPerson?: string;
  /** Set on the id of a Discord channel or thread: what it is ("Channel of the command"), for "discord_channel" fields. */
  discordChannel?: string;
  /** The id of a Discord message the workflow sent itself, for "discord_message" fields. */
  discordMessage?: true;
  /** Set next to `discordMessage` when that message is a poll, for "discord_poll" fields. */
  discordPoll?: true;
  /** Somebody's name that stands on its own, without an id next to it: a shared check doesn't say who it compares with. */
  namesPerson?: true;
  /** Names something of the streamer's own account (their server, a channel, a role): a shared check doesn't say what it compares with. */
  ownAccount?: true;
  /**
   * Left out of the value pickers (@ list, condition values): a username that
   * only differs from the display name in case, an id nobody reads. Still valid
   * in templates and conditions, so workflows that use it keep working.
   */
  hidden?: boolean;
  /** A link to a picture in the streamer's own media: picture settings in Discord steps offer it. */
  picture?: true;
  /** Text a viewer typed, which may be a number ("!setdeaths 12"), so number boxes offer it too. */
  typed?: boolean;
  /** A fixed set of values ("1", "2", "3" for a tier): pickers show a dropdown instead of a text box. */
  options?: readonly { value: string; label: string }[];
  /**
   * "time": a time of day ("20:00"), so checks ask whether it's before or after another.
   * "roles": the roles of a Discord member. A text shows their names, and a check asks
   * whether one is in there, by its id.
   */
  format?: "time" | "roles";
  /** Only given while a setting has one of these values. The same key can be there twice, once per kind of value ("Wait for something"). */
  showWhen?: ShowWhen;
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
  /** Not offered in the picker: internal and test steps, and ones that have a better replacement. */
  hidden?: boolean;
  /** The settings a new step starts with, when its branches depend on them ("Choose a path" starts with one path). */
  initialConfig?: Record<string, unknown>;
  /**
   * The ways out of a step that branches by its settings or by how it went, in
   * canvas order: for an action the one where it worked first, and its handler
   * says which (`way`). Reads the raw stored config, which may be half filled in. Without it: `next`, or
   * Yes and No for a condition (graph.ts `branchesOf`).
   */
  branches?(config: Record<string, unknown>): readonly StepBranch[];
};

export type StepBranch = { kind: EdgeKind; label: string | null };

export type TriggerDef<C extends z.ZodType = z.ZodType> = StepBase<C> & {
  kind: "trigger";
  /**
   * `scopes`: what the token needs before Twitch sends this event at all (its EventSub subscription's scope).
   * `product`: a product the streamer needs besides their workflow plan.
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
  /** `product`: a product the streamer needs besides their workflow plan. */
  requires?: { scopes?: readonly TwitchScope[]; product?: StepProduct };
  /** Config keys that point at an overlay element; saved to workflow_resource_refs. */
  overlayItemKeys?: readonly string[];
  /** It does something to a viewer or the channel (a ban, a raid, an ad), not just a message or a clip: a test asks first. */
  askBeforeTest?: true;
  /** A test run leaves this step out; the reason the history and the preview show. */
  skippedInTest?: string;
};

export type StepDef = TriggerDef | ConditionDef | ActionDef;

/** The values a step gives with these settings. */
export function outputsOf(step: StepDef, config: Record<string, unknown>): readonly OutputDef[] {
  if (step.kind === "condition") return [];
  return (step.outputs ?? []).filter((output) => isFieldShown(output, config, step));
}

/** A step's settings as they apply to this config: without the ones another setting hides. */
export function visibleFields(step: Pick<StepDef, "fields" | "config">, config: Record<string, unknown>): FieldDef[] {
  return step.fields.filter((field) => isFieldShown(field, config, step));
}

export function defineTrigger<C extends z.ZodType>(def: TriggerDef<C>): TriggerDef<C> {
  return def;
}

export function defineCondition<C extends z.ZodType>(def: ConditionDef<C>): ConditionDef<C> {
  return def;
}

export function defineAction<C extends z.ZodType>(def: ActionDef<C>): ActionDef<C> {
  return def;
}
