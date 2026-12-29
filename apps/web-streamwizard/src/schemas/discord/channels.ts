import { z } from "zod";
import { discordServerSchema } from "../discord";

/** What Discord takes. */
export const CHANNEL_NAME_MAX = 100;

export const makeChannelSchema = discordServerSchema
  .extend({
    name: z.string().trim().min(1, "Give the channel a name.").max(CHANNEL_NAME_MAX, `A name holds up to ${CHANNEL_NAME_MAX} characters.`),
    /** Everybody reads it, and only the bot and whoever runs the server write in it. */
    readOnly: z.boolean(),
  })
  .strict();
