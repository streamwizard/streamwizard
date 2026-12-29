import { z } from "zod";
import { guidSchema, snowflakeSchema } from "@repo/schemas/ids";
import { builtMessageSchema, type MessageElement } from "@repo/discord-message";
import { AGREE_TEXT_MAX } from "@/lib/discord/welcome/join-role";
import { WELCOME_MAX_ELEMENTS } from "@/lib/discord/welcome/message";
import { discordServerSchema } from "@/schemas/discord";
import { streamerMessageSchema } from "@/schemas/discord/messages";

/** The other buttons and a role dropdown do something the bot doesn't do for a welcome. */
const isOffered = (element: MessageElement): boolean =>
  element.type !== "roles" && (element.type !== "buttons" || element.buttons.every((button) => button.kind === "link"));

export const discordWelcomeSchema = discordServerSchema
  .extend({
    /** Null: none picked, which only works while it is off. */
    channelId: snowflakeSchema.nullable(),
    message: builtMessageSchema
      .refine(({ elements }) => elements.length <= WELCOME_MAX_ELEMENTS, `A join message can have ${WELCOME_MAX_ELEMENTS} parts at most.`)
      .refine(({ elements }) => elements.every(isOffered), "A join message can only have buttons that open a link. Take the others out."),
  })
  .strict();

export const discordJoinRoleSchema = discordServerSchema
  .extend({
    /** The role everybody gets who joins. Null: none, which only works while it is off. */
    roleId: snowflakeSchema.nullable(),
    /** They get it by pressing the button under the rules, not by joining. */
    afterRules: z.boolean(),
    /** On that button. Empty: our own words. */
    buttonText: z.string().trim().max(AGREE_TEXT_MAX, `A button holds up to ${AGREE_TEXT_MAX} characters.`),
  })
  .strict();

/** The first rules of a server. After that they are saved and posted like any other message. */
export const startRulesSchema = discordServerSchema.extend({ channelId: snowflakeSchema.nullable(), message: streamerMessageSchema }).strict();

/** Null: the message stays, and isn't the rules any more. */
export const pickRulesSchema = discordServerSchema.extend({ messageId: guidSchema.nullable() }).strict();

export type DiscordWelcomeForm = Omit<z.input<typeof discordWelcomeSchema>, "guildId">;
export type DiscordJoinRoleForm = Omit<z.input<typeof discordJoinRoleSchema>, "guildId">;
