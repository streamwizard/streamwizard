import { z } from "zod";
import { builtMessageSchema, DEFAULT_MAX_ELEMENTS, type MessageElement } from "@repo/discord-message";
import { guidSchema, snowflakeSchema } from "@repo/schemas/ids";
import { ScheduleSchema } from "@repo/workflows/schedule/schedule";
import { MESSAGE_NAME_MAX } from "@/lib/discord/messages/design";
import { STARTING_POINT_IDS } from "@/lib/discord/messages/starting-points";
import { REPEATS } from "@/lib/discord/messages/timing";
import { discordServerSchema } from "../discord";

/** Far more than Discord takes in one message, and small enough to keep. */
const MESSAGE_SIZE_MAX = 200_000;

/** Banners need our own pictures, and the actions of the builder only work in StreamWizard's server. A link, a role or a workflow is theirs to use. */
const isOffered = (element: MessageElement): boolean =>
  element.type === "embed" || element.type === "foldout" || (element.type === "buttons" && element.buttons.every(({ kind }) => kind !== "action"));

/** A message as the streamer's builder makes it. It may be half finished: what Discord asks of it is checked before it goes out. */
export const streamerMessageSchema = builtMessageSchema
  .refine(({ elements }) => elements.every(isOffered), "This message has something that doesn't work in your server. Reload the page and take it out.")
  .refine(({ elements }) => elements.length <= DEFAULT_MAX_ELEMENTS, `A message holds up to ${DEFAULT_MAX_ELEMENTS} parts. Take one out first.`)
  .refine((message) => JSON.stringify(message).length <= MESSAGE_SIZE_MAX, "This message is too long. Make it shorter, or split it in two.");

const oneOfServerSchema = discordServerSchema.extend({ id: guidSchema }).strict();

export const createMessageSchema = discordServerSchema.extend({ start: z.enum(STARTING_POINT_IDS) }).strict();

/** For copying, posting and deleting one message, and for deleting one time it is sent. */
export const oneMessageSchema = oneOfServerSchema;

export const saveMessageSchema = oneOfServerSchema.extend({
  name: z
    .string()
    .trim()
    .min(1, "Give the message a name.")
    .max(MESSAGE_NAME_MAX, `A name holds up to ${MESSAGE_NAME_MAX} characters.`),
  /** Null: no channel picked yet. */
  channelId: snowflakeSchema.nullable(),
  message: streamerMessageSchema,
});

const repeats = REPEATS.map((repeat) => repeat.everyMinutes);

export const messageTimingSchema = z.strictObject({
  everyMinutes: z
    .number()
    .nullable()
    .refine((minutes) => repeats.includes(minutes), "Pick how often it goes out."),
  weekday: z.number().int().min(0).max(6),
  date: z.iso.date("Pick a date."),
  time: ScheduleSchema.shape.time,
  timeZone: ScheduleSchema.shape.timeZone,
});

export const saveMessageScheduleSchema = discordServerSchema
  .extend({
    /** Null: a new one. */
    id: guidSchema.nullable(),
    messageId: guidSchema,
    channelId: snowflakeSchema,
    timing: messageTimingSchema,
    deletePrevious: z.boolean(),
  })
  .strict();

export const switchMessageScheduleSchema = oneOfServerSchema.extend({ enabled: z.boolean() });
