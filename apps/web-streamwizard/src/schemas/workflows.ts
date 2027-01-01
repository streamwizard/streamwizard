import { z } from "zod";
import { guidSchema, snowflakeSchema } from "@repo/schemas/ids";

/** "Save" in the builder. The definition is checked by `validateDefinition` on the server, not here. */
export const saveWorkflowSchema = z.object({
  workflowId: guidSchema,
  name: z.string().trim().min(1, "Give your workflow a name.").max(100, "Keep the name under 100 characters."),
  definition: z.unknown(),
  /** Null leaves On/Off as it is. */
  enabled: z.boolean().nullable(),
  /** The version the edits were made on; null saves over whatever is there. */
  expectedVersion: z.number().int().positive().nullable(),
});
export type SaveWorkflowInput = z.infer<typeof saveWorkflowSchema>;

/** The workflows ticked in the table, to delete them. */
export const workflowIdsSchema = z.array(guidSchema).min(1).max(200);

export const setWorkflowEnabledSchema = z.object({ workflowId: guidSchema, enabled: z.boolean() });

/** The server and channel a streamer picked before a Discord template is made. */
export const templateDiscordSchema = z.object({ serverId: snowflakeSchema.optional(), channelId: snowflakeSchema.optional() });

export const templateSlugSchema = z.string().regex(/^[a-z0-9-]{1,60}$/);

/** A channel point reward StreamWizard makes for the streamer's workflows (Twitch's own limits). */
export const newWorkflowRewardSchema = z.object({
  title: z.string().trim().min(1, "Give it a title.").max(45, "Twitch allows 45 characters."),
  cost: z.number().int().min(1).max(10_000_000),
  prompt: z.string().trim().max(200).default(""),
  inputRequired: z.boolean().default(false),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default("#9e7aff"),
});
export type NewWorkflowReward = z.input<typeof newWorkflowRewardSchema>;

/** The library shows these texts as they are, so they have to say something. */
export const shareWorkflowSchema = z.object({
  workflowId: guidSchema,
  /** The version the preview showed. */
  version: z.number().int().positive(),
  name: z.string().trim().min(1, "Give it a name.").max(100, "Keep the name under 100 characters."),
  description: z.string().trim().min(10, "Say in a sentence what it does.").max(500, "Keep the description under 500 characters."),
  showMaker: z.boolean(),
});
export type ShareWorkflowInput = z.infer<typeof shareWorkflowSchema>;

export const showMakerSchema = z.object({ workflowId: guidSchema, showMaker: z.boolean() });

export const sharedSlugSchema = z.string().regex(/^[a-z0-9-]{1,80}$/);
