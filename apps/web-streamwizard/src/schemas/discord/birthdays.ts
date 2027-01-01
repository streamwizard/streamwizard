import { z } from "zod";
import { builtMessageSchema, type MessageElement } from "@repo/discord-message";
import { snowflakeSchema } from "@repo/schemas/ids";
import { BIRTHDAY_MAX_ELEMENTS, namesTheBirthday } from "@/lib/discord/birthdays/message";
import { discordServerSchema, timeZoneSchema } from "@/schemas/discord";

/** The other buttons and a role dropdown do something the bot doesn't do for a birthday. */
const isOffered = (element: MessageElement): boolean =>
  element.type !== "roles" && (element.type !== "buttons" || element.buttons.every(({ kind }) => kind === "link" || kind === "birthday"));

export const discordBirthdaysSchema = discordServerSchema
  .extend({
    /** Null: none picked, which only works while it is off. */
    channelId: snowflakeSchema.nullable(),
    message: builtMessageSchema
      .refine(({ elements }) => elements.length <= BIRTHDAY_MAX_ELEMENTS, `A birthday message can have ${BIRTHDAY_MAX_ELEMENTS} parts at most.`)
      .refine(({ elements }) => elements.every(isOffered), "A birthday message can only have buttons that open a link or ask for a birthday. Take the others out.")
      .refine(namesTheBirthday, "Your message doesn't say whose birthday it is. Put {birthdays} somewhere in the text."),
    /** On the clock of the time zone. */
    hour: z.number().int().min(0).max(23),
    timeZone: timeZoneSchema,
    ping: z.boolean(),
    /** The role they have for the day. Null: none. */
    roleId: snowflakeSchema.nullable(),
    /** Everybody can ask for the next birthdays. */
    list: z.boolean(),
    /** Also says who joined a whole number of years ago. */
    serverYears: z.boolean(),
  })
  .strict();

type Saved = Omit<z.input<typeof discordBirthdaysSchema>, "guildId">;
/** `timeZone` is null until they set it up: then it is the one of their browser. */
export type DiscordBirthdaysForm = Omit<Saved, "timeZone"> & { timeZone: string | null };
