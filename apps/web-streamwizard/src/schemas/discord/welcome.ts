import { z } from "zod";
import { snowflakeSchema } from "@repo/schemas/ids";
import { builtMessageSchema, type MessageElement } from "@repo/discord-message";
import { WELCOME_MAX_ELEMENTS } from "@/lib/discord/welcome/message";
import { discordServerSchema } from "@/schemas/discord";

/** Banners need our own pictures, and the other buttons do something the bot doesn't do for a welcome. */
const isOffered = (element: MessageElement): boolean =>
  element.type === "embed" ||
  element.type === "foldout" ||
  (element.type === "buttons" && element.buttons.every((button) => button.kind === "link"));

export const discordWelcomeSchema = discordServerSchema
  .extend({
    /** Null: none picked, which only works while it is off. */
    channelId: snowflakeSchema.nullable(),
    message: builtMessageSchema
      .refine(({ elements }) => elements.length <= WELCOME_MAX_ELEMENTS, `A welcome message can have ${WELCOME_MAX_ELEMENTS} parts at most.`)
      .refine(({ elements }) => elements.every(isOffered), "A welcome message can have embeds, fold-outs and buttons with a link. Take the rest out."),
    /** The role everybody gets who joins. Null: none. */
    roleId: snowflakeSchema.nullable(),
  })
  .strict();

export type DiscordWelcomeForm = Omit<z.input<typeof discordWelcomeSchema>, "guildId">;
