import { z } from "zod";
import { guidSchema } from "@repo/schemas/ids";

/** "Save" in the builder. The definition is checked by `validateDefinition` on the server, not here. */
export const saveWorkflowSchema = z.object({
  workflowId: guidSchema.nullable(),
  name: z.string().trim().min(1, "Give your workflow a name.").max(100, "Keep the name under 100 characters."),
  definition: z.unknown(),
  /** Null leaves On/Off as it is. */
  enabled: z.boolean().nullable(),
  /** The version the edits were made on; null saves over whatever is there. */
  expectedVersion: z.number().int().positive().nullable(),
});
export type SaveWorkflowInput = z.infer<typeof saveWorkflowSchema>;

export const setWorkflowEnabledSchema = z.object({ workflowId: guidSchema, enabled: z.boolean() });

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
