import { z } from "zod";
import {
  findUnknownVariables,
  placeholderFor,
  TICKET_BUTTON_LABEL_MAX,
  TICKET_PANEL_LAYOUTS,
  ticketChannelNameSchema,
  type TicketMessageKey,
} from "@repo/discord-message";
import { discordEmojiSchema } from "@repo/schemas/discord-emoji";
import { guidSchema, SNOWFLAKE_PATTERN } from "@repo/schemas/ids";
import {
  TICKET_ACTIVE_LIMIT,
  TICKET_DESCRIPTION_MAX,
  TICKET_FIELD_LABEL_MAX,
  TICKET_FIELD_PLACEHOLDER_MAX,
  TICKET_FORM_MAX_FIELDS,
  TICKET_LIMIT_MAX,
  TICKET_NAME_MAX,
  TICKET_ROLES_MAX,
  TICKET_SELECT_MAX_OPTIONS,
  TICKET_SELECT_OPTION_MAX,
} from "@repo/supabase/queries/tickets/config";
import { isValidTimeZone, WORKING_DAYS, WORKING_RANGES_PER_DAY } from "@repo/supabase/queries/tickets/hours";
import { hoursProblem } from "@/lib/discord/tickets/hours";
import {
  CLOSE_MODES,
  PANEL_NAME_MAX,
  PANEL_TEXT_MAX,
  PANEL_TITLE_MAX,
  QUESTION_TYPES,
  QUIET_CHOICES,
  SLOW_MODE_CHOICES,
  WAIT_CHOICES,
} from "@/lib/discord/tickets/limits";
import { OPENING_MAX } from "@/lib/discord/tickets/opening";
import { type BotTextVariables, messageVariables, OPENING_VARIABLES, TEXT_MAX } from "@/lib/discord/tickets/texts";
import { discordServerSchema } from "@/schemas/discord";

const picked = (missing: string) => z.string(missing).regex(SNOWFLAKE_PATTERN, missing);
const words = (what: string, max: number) => z.string().trim().min(1, `Fill in ${what}.`).max(max, `Keep ${what} under ${max + 1} characters.`);
const optionalWords = (what: string, max: number) => z.string().trim().max(max, `Keep ${what} under ${max + 1} characters.`);

/** Each once: Discord refuses a ping that names a role twice. */
const roleIds = z
  .array(picked("Pick the roles from the list."))
  .max(TICKET_ROLES_MAX, `Pick up to ${TICKET_ROLES_MAX} roles.`)
  .transform((ids) => [...new Set(ids)]);

const NOT_A_LIMIT = `Fill in a whole number from 1 to ${TICKET_LIMIT_MAX}, or leave it empty.`;
/** How many tickets can be open at once. Null: no limit. */
const limit = z.int(NOT_A_LIMIT).min(1, NOT_A_LIMIT).max(TICKET_LIMIT_MAX, NOT_A_LIMIT).nullable();

/** A text with placeholders that the bot fills in. */
const botText = (what: string, max: number, { known }: BotTextVariables) =>
  optionalWords(what, max).superRefine((text, ctx) => {
    const [unknown] = findUnknownVariables(text, known.map(({ key }) => key));
    if (unknown) ctx.addIssue({ code: "custom", message: `The bot can't fill in ${placeholderFor(unknown)} there. Use the buttons under the text.` });
  });
/** One of the bot's own texts. Empty: what the bot says by itself. */
const messageText = (what: string, key: TicketMessageKey) => botText(what, TEXT_MAX[key], messageVariables(key));

const staffRoleId = picked("Pick the role of the people who answer tickets.");
/** Null: the bot makes a category for them. */
const discordCategoryId = picked("Pick the category the ticket channels go in.").nullable();

export const ticketSetUpSchema = discordServerSchema
  .extend({ staffRoleId, channelId: picked("Pick the channel where people can open a ticket."), discordCategoryId })
  .strict();

export const ticketSwitchSchema = discordServerSchema.extend({ enabled: z.boolean() }).strict();

export const ticketSettingsSchema = discordServerSchema
  .extend({
    staffRoleId,
    discordCategoryId,
    maxOpenPerMember: limit,
    /** Whoever has one of these can't open a ticket. */
    blockedRoleIds: roleIds,
    /** Once somebody of the team takes a ticket, the others don't see it any more. */
    hideTaken: z.boolean(),
  })
  .strict();
export type TicketSettingsForm = Omit<z.input<typeof ticketSettingsSchema>, "guildId">;

const quietHours = z.literal(QUIET_CHOICES.map(({ value }) => value));

export const ticketClosingSchema = discordServerSchema
  .extend({
    closeMode: z.enum(CLOSE_MODES.map(({ value }) => value)),
    /** How long the question of a member who may not close it stays open. */
    questionHours: quietHours,
    /** Null: no reminder, and then nothing closes by itself either. */
    remindAfterHours: quietHours.nullable(),
    closeAfterHours: quietHours.nullable(),
    closeWhenMemberLeaves: z.boolean(),
    sendCopy: z.boolean(),
    texts: z.strictObject({
      closeDm: messageText("the message with the copy", "closeDm"),
      feedbackPrompt: messageText("the question for a rating", "feedbackPrompt"),
      staleWarning: messageText("the reminder", "staleWarning"),
      closingSoon: messageText("the reminder", "closingSoon"),
      autoClosed: messageText("the reason", "autoClosed"),
      closeRequest: messageText("the question to your team", "closeRequest"),
    }),
  })
  .strict();
export type TicketClosingForm = Omit<z.input<typeof ticketClosingSchema>, "guildId">;

const NOT_A_TIME = "Fill in both times, or take that line out.";
const clock = z.string(NOT_A_TIME).regex(/^([01]\d|2[0-3]):[0-5]\d$/, NOT_A_TIME);
const times = z
  .strictObject({ start: clock, end: clock })
  // From midnight to midnight is a whole day.
  .refine(({ start, end }) => start !== end || end === "00:00", "One of the times starts and ends at the same moment. Change one of them.");

/** When the team is there. Off: always, as far as the bot says. */
export const ticketHoursSchema = discordServerSchema
  .extend({
    enabled: z.boolean(),
    timeZone: z.string().max(64).refine(isValidTimeZone, "Pick a time zone."),
    /** An end before the start is on the next day. */
    days: z.record(z.enum(WORKING_DAYS), z.array(times).max(WORKING_RANGES_PER_DAY, `A day can have ${WORKING_RANGES_PER_DAY} times at most.`)),
    notice: messageText("the text", "workingHoursNotice"),
  })
  .strict()
  .superRefine(({ enabled, timeZone, days }, ctx) => {
    const problem = enabled ? hoursProblem(timeZone, days) : null;
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });
export type TicketHoursForm = Omit<z.input<typeof ticketHoursSchema>, "guildId">;

export const ticketPanelFormSchema = discordServerSchema
  .extend({
    /** Left out: a new panel. */
    panelId: guidSchema.optional(),
    name: words("a name for the panel", PANEL_NAME_MAX),
    title: words("a title", PANEL_TITLE_MAX),
    text: optionalWords("the text", PANEL_TEXT_MAX),
    buttonLabel: words("a text on the button", TICKET_BUTTON_LABEL_MAX),
    buttonEmoji: discordEmojiSchema,
    layout: z.enum(TICKET_PANEL_LAYOUTS),
    subjectIds: z.array(guidSchema).min(1, "Choose at least one subject people can pick.").max(TICKET_ACTIVE_LIMIT),
    channelId: picked("Pick the channel the panel goes in."),
  })
  .strict();
export type TicketPanelForm = Omit<z.input<typeof ticketPanelFormSchema>, "guildId" | "panelId">;

export const ticketPanelIdSchema = discordServerSchema.extend({ panelId: guidSchema }).strict();

const LIST_CHOICES = `A list needs 1 to ${TICKET_SELECT_MAX_OPTIONS} choices, each on its own line.`;

const questionSchema = z
  .object({
    /** Left out: a new question. */
    id: guidSchema.optional(),
    type: z.enum(QUESTION_TYPES.map(({ value }) => value)),
    label: words("every question", TICKET_FIELD_LABEL_MAX),
    hint: optionalWords("the hint of a question", TICKET_FIELD_PLACEHOLDER_MAX),
    required: z.boolean(),
    /** Only for a list. */
    choices: z.array(words("every choice of a list", TICKET_SELECT_OPTION_MAX)).max(TICKET_SELECT_MAX_OPTIONS, LIST_CHOICES),
  })
  .strict()
  .refine(({ type, choices }) => type !== "list" || choices.length > 0, LIST_CHOICES)
  .refine(({ choices }) => new Set(choices).size === choices.length, "A list has the same choice twice. Change one of them.");
export type TicketQuestion = z.input<typeof questionSchema>;

/** What a ticket can be about, with the questions somebody answers first. The database calls it a category, like Discord calls something else. */
export const ticketSubjectSchema = discordServerSchema
  .extend({
    /** Left out: a new subject. */
    subjectId: guidSchema.optional(),
    name: words("a name", TICKET_NAME_MAX),
    description: optionalWords("the description", TICKET_DESCRIPTION_MAX),
    emoji: discordEmojiSchema,
    enabled: z.boolean(),
    askRating: z.boolean(),
    /** They need all of these. */
    requiredRoleIds: roleIds,
    waitSeconds: z.literal(WAIT_CHOICES.map(({ value }) => value)),
    maxOpenPerMember: limit,
    /** By everybody together. */
    maxOpenTogether: limit,
    /** Besides the role that answers every ticket. */
    staffRoleIds: roleIds,
    /** Empty: the role that answers every ticket. */
    pingRoleIds: roleIds,
    canTake: z.boolean(),
    opening: botText("the first message", OPENING_MAX, OPENING_VARIABLES),
    /** Null: where all tickets go. */
    discordCategoryId: z.string().regex(SNOWFLAKE_PATTERN, "Pick a category from the list.").nullable(),
    channelName: ticketChannelNameSchema,
    slowModeSeconds: z.literal(SLOW_MODE_CHOICES.map(({ value }) => value)),
    questions: z.array(questionSchema).max(TICKET_FORM_MAX_FIELDS, `Discord shows ${TICKET_FORM_MAX_FIELDS} questions at most.`),
  })
  .strict();
export type TicketSubjectForm = Omit<z.input<typeof ticketSubjectSchema>, "guildId" | "subjectId">;

export const ticketSubjectIdSchema = discordServerSchema.extend({ subjectId: guidSchema }).strict();

/** Every subject once, in the order people see them. */
export const ticketSubjectOrderSchema = discordServerSchema.extend({ subjectIds: z.array(guidSchema).min(1).max(TICKET_ACTIVE_LIMIT) }).strict();
