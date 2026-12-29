import { z } from "zod";
import { isOneVariable } from "../variables/resolve";
import { defineAction, type FieldDef, type OutputDef, type StepDef } from "./types";

/**
 * Saved values: they last between runs and are shared with custom widgets.
 *
 * Channel values are the streamer's own key/value store (`user_states`, the
 * same keys widgets read with `StreamWizard.userState`). Viewer values are one
 * value per viewer for a key the streamer made first (`viewer_states`), like
 * points per chatter. The engine writes through `@repo/user-state`, which
 * pushes every change to open overlays.
 *
 * Later steps can also read any value straight in text and checks:
 * `{{ state.deaths }}`, `{{ viewer.points }}` (the event's viewer).
 *
 * The words here are for people who never heard of a variable: they see names
 * ("Death count"), never keys ("death_count"), and one Update step does every
 * change, so there is no wrong step to pick.
 */

/** Same shape the database allows for a streamer's own key (no `sys.` prefix). */
export const STATE_KEY_PATTERN = /^[a-z0-9_]{1,64}$/;
const stateKey = z.string().trim().regex(STATE_KEY_PATTERN);

/** The key for a name someone typed: "Death count!" → "death_count". Empty when nothing usable is left. */
export function valueKey(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .slice(0, 64)
    .replace(/^_+|_+$/g, "");
}

/** A key as people read it: "death_count" → "Death count". */
export function valueName(key: string): string {
  const words = key.replace(/_+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : key;
}

/** A Twitch user id template ("{{ event.user.id }}"); empty means the viewer the event is about. */
const viewerId = z.string().trim().max(200).default("");

const channelKeyField = { key: "key", label: "Which value", input: "state_key" } as const;
const viewerKeyField = { key: "key", label: "Which value", input: "viewer_state_key" } as const;
const whoField = { key: "viewerId", label: "Whose", input: "user", emptyIsStarter: true } as const;

const updateShape = {
  action: z.enum(["add", "take", "set", "yes", "no", "flip"]).default("add"),
  /** Unused by yes, no and flip. A number for add and take, anything for set; or a template that gives it ("{{ event.bits }}"). */
  value: z.string().trim().max(500).default(""),
};

export type Update = { action: "add" | "take" | "set" | "yes" | "no" | "flip"; value: string };

/** Increase and Decrease need a number or one value that gives it ("1 {{ event.viewers }}" would read "1 42"); Set to takes anything. */
const hasAmount = (c: Update) =>
  (c.action !== "add" && c.action !== "take") || isOneVariable(c.value) || (c.value !== "" && Number.isFinite(Number(c.value)));
const NEEDS_NUMBER = { message: 'Put one number in "How much", like 5.', path: ["value"] };

const updateFields: readonly FieldDef[] = [
  {
    key: "action",
    label: "What to do",
    input: "select",
    options: [
      { value: "add", label: "Increase", forKind: ["number"] },
      { value: "take", label: "Decrease", forKind: ["number"] },
      { value: "set", label: "Set to", forKind: ["number", "string"] },
      { value: "yes", label: "Set to Yes", forKind: ["boolean"] },
      { value: "no", label: "Set to No", forKind: ["boolean"] },
      { value: "flip", label: "Flip (Yes becomes No, No becomes Yes)", forKind: ["boolean"] },
    ],
  },
  { key: "value", label: "How much", input: "template", oneNumber: true, min: 1, placeholder: "1", showWhen: { key: "action", in: ["add", "take"] } },
  { key: "value", label: "New value", input: "template", numberForNumbers: true, placeholder: "A number or text", showWhen: { key: "action", in: ["set"] } },
];

/** A setting's choices for a saved value of this kind (null: not known, so all of them), and the one already chosen. */
export function optionsFor(field: FieldDef, kind: OutputDef["type"] | null, chosen?: unknown): NonNullable<FieldDef["options"]> {
  return (field.options ?? []).filter((option) => kind === null || !option.forKind || option.forKind.includes(kind) || option.value === chosen);
}

/** A setting as it is for a saved value of this kind: only choices that fit it, and a number box when it holds a number. */
export function fieldFor(field: FieldDef, kind: OutputDef["type"] | null, chosen?: unknown): FieldDef {
  if (field.options) return { ...field, options: optionsFor(field, kind, chosen) };
  if (field.numberForNumbers && kind === "number") return { ...field, oneNumber: true, min: 0, placeholder: "0" };
  return field;
}

/**
 * An Update step's settings after picking a value of kind `kind`, coming from
 * one of kind `was`. Another kind starts over with something that fits: a
 * viewer's name left in "New value" must not end up in a counter.
 */
export function fitUpdate(config: Record<string, unknown>, kind: OutputDef["type"], was: OutputDef["type"]): Record<string, unknown> {
  const field = updateFields.find((f) => f.key === "action");
  if (kind === was || !field || !("action" in config)) return config;
  return { ...config, action: optionsFor(field, kind)[0]?.value, value: kind === "number" ? START_WITH_ONE.value : "" };
}

const START_WITH_ONE = { action: "add", value: "1" } as const;

function updateSummary(c: Update, name: string): string {
  if (c.action === "add") return `Increase ${name} by ${c.value}`;
  if (c.action === "take") return `Decrease ${name} by ${c.value}`;
  if (c.action === "yes") return `Set ${name} to Yes`;
  if (c.action === "no") return `Set ${name} to No`;
  if (c.action === "flip") return `Flip ${name}`;
  return `Set ${name} to ${c.value || "nothing"}`;
}

const newValueOutput: readonly OutputDef[] = [{ key: "value", label: "The new value", type: "string" }];

const valueOutputs: readonly OutputDef[] = [
  { key: "value", label: "The value", type: "string" },
  { key: "exists", label: "Is there a value", type: "boolean" },
];

// ── Channel values ──────────────────────────────────────────────────────────

const CHANNEL = "For your channel";

export const stateChannelUpdate = defineAction({
  type: "state.channel_update",
  kind: "action",
  provider: "state",
  category: CHANNEL,
  label: "Update a value",
  icon: "hash",
  help: "Increase it, decrease it, or set it to something new. It stays saved after your stream, like a death counter or a goal.",
  config: z.object({ key: stateKey, ...updateShape }).refine(hasAmount, NEEDS_NUMBER),
  fields: [{ ...channelKeyField, canCreate: true }, ...updateFields],
  initialConfig: START_WITH_ONE,
  outputs: newValueOutput,
  summary: (c) => updateSummary(c, valueName(c.key)),
});

export const stateChannelGet = defineAction({
  type: "state.channel_get",
  kind: "action",
  provider: "state",
  category: CHANNEL,
  label: "Get a value",
  icon: "search",
  help: "Looks up a saved value so the next steps can use it. Changes nothing.",
  config: z.object({ key: stateKey }),
  fields: [channelKeyField],
  outputs: valueOutputs,
  summary: (c) => `Get ${valueName(c.key)}`,
});

export const stateChannelRemove = defineAction({
  type: "state.channel_remove",
  kind: "action",
  provider: "state",
  category: CHANNEL,
  label: "Remove a value",
  icon: "eraser",
  help: "Deletes a saved value. To put a counter back to 0, use Update a value instead.",
  config: z.object({ key: stateKey }),
  fields: [channelKeyField],
  summary: (c) => `Remove ${valueName(c.key)}`,
});

// ── Viewer values ───────────────────────────────────────────────────────────

const VIEWER = "For each viewer";

export const stateViewerUpdate = defineAction({
  type: "state.viewer_update",
  kind: "action",
  provider: "state",
  category: VIEWER,
  label: "Update a viewer's value",
  icon: "user-round-pen",
  help: "Every viewer has their own, like points. Increase it, decrease it, or set it to something new.",
  config: z.object({ viewerId, key: stateKey, ...updateShape }).refine(hasAmount, NEEDS_NUMBER),
  fields: [{ ...viewerKeyField, canCreate: true }, whoField, ...updateFields],
  initialConfig: START_WITH_ONE,
  outputs: newValueOutput,
  summary: (c) => updateSummary(c, `their ${valueName(c.key)}`),
});

export const stateViewerGet = defineAction({
  type: "state.viewer_get",
  kind: "action",
  provider: "state",
  category: VIEWER,
  label: "Get a viewer's value",
  icon: "user-round-search",
  help: "Looks up one viewer's value, like their points, so the next steps can use it. Changes nothing.",
  config: z.object({ viewerId, key: stateKey }),
  fields: [viewerKeyField, whoField],
  outputs: valueOutputs,
  summary: (c) => `Get their ${valueName(c.key)}`,
});

export const stateViewerRemove = defineAction({
  type: "state.viewer_remove",
  kind: "action",
  provider: "state",
  category: VIEWER,
  label: "Remove a viewer's value",
  icon: "eraser",
  help: "Deletes one viewer's value, so they start over. Other viewers keep theirs.",
  config: z.object({ viewerId, key: stateKey }),
  fields: [viewerKeyField, whoField],
  summary: (c) => `Remove their ${valueName(c.key)}`,
});

export const VIEWER_TOP_MAX = 10;

export const stateViewerTop = defineAction({
  type: "state.viewer_top",
  kind: "action",
  provider: "state",
  category: VIEWER,
  label: "Get the top viewers",
  icon: "trophy",
  help: "Makes a leaderboard of the viewers with the most, like the most points, ready to post in chat. Changes nothing.",
  config: z.object({ key: stateKey, count: z.number().int().min(1).max(VIEWER_TOP_MAX).default(3) }),
  fields: [{ ...viewerKeyField, onlyNumbers: true }, { key: "count", label: "How many viewers", input: "number", placeholder: "3", min: 1, max: VIEWER_TOP_MAX }],
  initialConfig: { count: 3 },
  outputs: [
    { key: "text", label: "The leaderboard", type: "string" },
    { key: "firstName", label: "Who is first", type: "string" },
    { key: "firstValue", label: "How much they have", type: "number" },
    { key: "count", label: "How many viewers are on it", type: "number" },
  ],
  summary: (c) => `Top ${c.count} by ${valueName(c.key)}`,
});

export const STATE_STEPS: readonly StepDef[] = [
  stateChannelUpdate,
  stateChannelGet,
  stateChannelRemove,
  stateViewerUpdate,
  stateViewerGet,
  stateViewerRemove,
  stateViewerTop,
];
