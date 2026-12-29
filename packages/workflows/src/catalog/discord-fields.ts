import { isSnowflake } from "@repo/schemas/ids";
import { z } from "zod";
import { onlyValuePath } from "../variables/resolve";
import { DiscordEmbedSchema, embedHasContent, text } from "./discord";
import type { FieldDef } from "./types";

/**
 * Settings the Discord steps share. An id in a setting only says what the
 * streamer picked: whether that server, channel or role is theirs is checked
 * against Discord and their own servers when the workflow is saved and again
 * when the step runs.
 */

const PICKED = "Invalid pick";

/** An id from a list, or one value of the event or an earlier step. Which values fit is up to the output's marker (definition/discord-checks.ts). */
export const DiscordIdOrValueSchema = z
  .string()
  .trim()
  .max(200)
  .refine((value) => isSnowflake(value) || onlyValuePath(value) !== null, PICKED);

/** One value of the event or an earlier step, never an id. */
export const DiscordValueSchema = z
  .string()
  .trim()
  .max(200)
  .refine((value) => onlyValuePath(value) !== null, PICKED);

export const DiscordRoleSchema = z.string().refine(isSnowflake, PICKED);

/** A forum channel. Never a value of the workflow: no event and no step gives one. */
export const DiscordForumSchema = z.string().refine(isSnowflake, PICKED);

/** A voice or stage channel. Never a value of the workflow either. */
export const DiscordVoiceSchema = z.string().refine(isSnowflake, PICKED);

/** Discord puts at most five tags on a forum post. */
export const FORUM_TAGS_MAX = 5;
export const DiscordTagsSchema = z.array(z.string().refine(isSnowflake, PICKED)).max(FORUM_TAGS_MAX, `Pick at most ${FORUM_TAGS_MAX} tags.`).default([]);

/** "" is every server of the streamer, or for a step that needs one: the only one they have. */
export const DiscordServerSchema = z
  .string()
  .refine((value) => value === "" || isSnowflake(value), PICKED)
  .default("");

// ---------------------------------------------------------------------------
// Pings
// ---------------------------------------------------------------------------

/** Who a message pings: nobody (""), "everyone", "here", a role (its id) or a member (a value of the workflow). */
export const DiscordPingSchema = z
  .string()
  .trim()
  .max(200)
  .refine((value) => readPing(value) !== null, PICKED)
  .default("");

export type DiscordPing =
  | { kind: "nobody" }
  | { kind: "everyone" }
  | { kind: "here" }
  | { kind: "role"; roleId: string }
  /** `value` is the template that gives the member's id. */
  | { kind: "member"; value: string };

/** What a ping setting means, or null when it's nothing it can hold. */
export function readPing(value: string): DiscordPing | null {
  if (value === "") return { kind: "nobody" };
  if (value === "everyone" || value === "here") return { kind: value };
  if (isSnowflake(value)) return { kind: "role", roleId: value };
  return onlyValuePath(value) === null ? null : { kind: "member", value };
}

// ---------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------

/** Discord fits five buttons in a row; a step has one row. */
export const DISCORD_BUTTONS_MAX = 5;
/** The same length and rule as a workflow button in the message builder (@repo/discord-message `isWorkflowButtonName`): both end up in the button's custom id. */
export const BUTTON_NAME_MAX = 32;
export const DISCORD_BUTTON_STYLES = ["primary", "secondary", "success", "danger"] as const;

const buttonName = (missing?: string) =>
  z
    .string()
    .trim()
    .min(1, missing)
    .max(BUTTON_NAME_MAX)
    .refine((name) => !/\p{Cc}/u.test(name), "A button's name is one line of text.");

/** The name a button and what listens to it share. People never see it. */
export const ButtonNameSchema = buttonName();

/** Names are typed twice, once on the button and once where it is waited for, so capitals don't count. */
export function sameButton(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export const DiscordButtonSchema = z.object({
  /** Goes in the custom id, so it stays the same while the button is edited. */
  id: z.string().regex(/^[A-Za-z0-9_-]{1,20}$/),
  /** The text on it, a template. The engine cuts it to Discord's 80 characters. */
  label: z.string().trim().min(1, "Give every button a text.").max(400),
  name: buttonName("Give every button a name."),
  style: z.enum(DISCORD_BUTTON_STYLES).default("secondary"),
});
export type DiscordButton = z.infer<typeof DiscordButtonSchema>;

export const DiscordButtonsSchema = z
  .array(DiscordButtonSchema)
  .max(DISCORD_BUTTONS_MAX)
  .refine((buttons) => new Set(buttons.map((button) => button.id)).size === buttons.length, "Two buttons share the same id. Remove one and add it again.")
  .default([]);

/** The buttons in stored settings, which may be half filled in. */
export function storedButtons(config: Record<string, unknown>): Partial<DiscordButton>[] {
  return Array.isArray(config.buttons) ? config.buttons.filter((button) => button !== null && typeof button === "object") : [];
}

// ---------------------------------------------------------------------------
// The message itself
// ---------------------------------------------------------------------------

/** What a sent and an edited message share. */
export const messageShape = {
  text: text(2000),
  embed: DiscordEmbedSchema.nullable().default(null),
  buttons: DiscordButtonsSchema,
};

export const MESSAGE_FIELDS = {
  text: {
    key: "text",
    label: "Message",
    input: "template",
    testTagged: true,
    help: "Leave it empty to post only the embed. An @ in here never pings anyone.",
  },
  embed: { key: "embed", label: "Embed", input: "discord_embed" },
  buttons: {
    key: "buttons",
    label: "Buttons",
    input: "discord_buttons",
    max: DISCORD_BUTTONS_MAX,
    help: 'A press starts every workflow with "Someone presses a button" and the same button name. "Wait for something" can also wait for it.',
  },
} as const satisfies Record<string, FieldDef>;

/** Discord refuses a message with nothing in it. */
export function messageHasContent(config: { text: string; embed: z.infer<typeof DiscordEmbedSchema> | null }): boolean {
  return config.text !== "" || (config.embed !== null && embedHasContent(config.embed));
}
export const EMPTY_MESSAGE = "Write a message or fill in the embed.";
