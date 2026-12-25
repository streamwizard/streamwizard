import { z } from "zod";
import { guidSchema, SNOWFLAKE_PATTERN } from "@repo/schemas/ids";
import { STAT_KINDS, STAT_TEXT_MAX } from "@/lib/discord/voice/stat-text";
import { discordServerSchema } from "@/schemas/discord";

const CHANNEL = "Pick the voice channel that shows it.";

const statText = {
  kind: z.enum(STAT_KINDS.map(({ kind }) => kind)),
  // Not trimmed: the space between the text and the number counts.
  before: z.string(),
  after: z.string(),
};
const fits = ({ before, after }: { before: string; after: string }) => before.length + after.length <= STAT_TEXT_MAX;
const TOO_LONG = `The text around it can be ${STAT_TEXT_MAX} characters at most.`;

export const newStatChannelSchema = discordServerSchema
  .extend({ ...statText, channelId: z.string(CHANNEL).regex(SNOWFLAKE_PATTERN, CHANNEL) })
  .strict()
  .refine(fits, TOO_LONG);

/** The channel stays the same: for another one there is a new entry. */
export const statChannelSchema = discordServerSchema
  .extend({ ...statText, statId: guidSchema })
  .strict()
  .refine(fits, TOO_LONG);
export type StatChannelForm = Pick<z.input<typeof statChannelSchema>, "kind" | "before" | "after">;

export const statChannelIdSchema = discordServerSchema.extend({ statId: guidSchema }).strict();
