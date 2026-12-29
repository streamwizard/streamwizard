import { z } from "zod";
import { guidSchema, SNOWFLAKE_PATTERN } from "@repo/schemas/ids";
import { discordServerSchema } from "@/schemas/discord";

/** What the database keeps of a text above a clip or a recap. */
export const POST_TEXT_MAX = 1500;
export const CLIP_MIN_VIEWS_MAX = 1_000_000;

const VIEWS = `Fill in a whole number of views, from 0 to ${CLIP_MIN_VIEWS_MAX.toLocaleString("en-US")}.`;

const channelSchema = (missing: string) => z.string(missing).regex(SNOWFLAKE_PATTERN, missing);
const postTextSchema = z.string().trim().max(POST_TEXT_MAX, `The text can be ${POST_TEXT_MAX} characters at most.`);

/** Which clips go to which channel. The form checks it before the action does. */
export const clipRuleSchema = discordServerSchema
  .extend({
    /** Left out: a new rule. */
    ruleId: guidSchema.optional(),
    channelId: channelSchema("Pick the channel the clips go to."),
    scope: z.enum(["all", "folder"]),
    folderId: guidSchema.nullable(),
    minViews: z.int(VIEWS).min(0, VIEWS).max(CLIP_MIN_VIEWS_MAX, VIEWS),
    text: postTextSchema,
    /** Only counts in an announcement channel. */
    sendToFollowers: z.boolean(),
  })
  .strict()
  .refine(({ scope, folderId }) => scope !== "folder" || folderId !== null, "Pick the folder the clips come from.");
export type ClipRuleForm = Omit<z.input<typeof clipRuleSchema>, "guildId" | "ruleId">;

export const clipRuleIdSchema = discordServerSchema.extend({ ruleId: guidSchema }).strict();

export const recapSchema = discordServerSchema
  .extend({ channelId: channelSchema("Pick the channel the recap goes to."), text: postTextSchema })
  .strict();
export type RecapForm = Omit<z.input<typeof recapSchema>, "guildId">;
