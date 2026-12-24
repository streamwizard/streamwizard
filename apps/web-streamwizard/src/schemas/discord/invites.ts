import { z } from "zod";
import { SNOWFLAKE_PATTERN } from "@repo/schemas/ids";
import { discordServerSchema } from "@/schemas/discord";

/** What the database keeps of a link's name. */
export const INVITE_NAME_MAX = 60;

const NAME_TOO_LONG = `A name can be ${INVITE_NAME_MAX} characters at most.`;
const NO_CHANNEL = "Pick the channel people see first.";

/** The last part of discord.gg/<code>, or of a server's own address. */
const codeSchema = z.string().regex(/^[\w-]{1,100}$/, "That isn't an invite link.");

export const discordInviteNameSchema = discordServerSchema
  .extend({
    code: codeSchema,
    /** Empty: no name of its own any more. */
    name: z.string().trim().max(INVITE_NAME_MAX, NAME_TOO_LONG),
  })
  .strict();

export const discordNewInviteSchema = discordServerSchema
  .extend({
    name: z.string().trim().min(1, "Give the link a name, so you know where you shared it.").max(INVITE_NAME_MAX, NAME_TOO_LONG),
    channelId: z.string(NO_CHANNEL).regex(SNOWFLAKE_PATTERN, NO_CHANNEL),
  })
  .strict();
