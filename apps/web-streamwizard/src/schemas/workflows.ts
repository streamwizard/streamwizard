import { z } from "zod";
import { guidSchema } from "@repo/schemas/ids";

/** "Save" in the builder. The definition is checked by `validateDefinition` on the server, not here. */
export const saveWorkflowSchema = z.object({
  workflowId: guidSchema.nullable(),
  name: z.string().trim().min(1, "Give your workflow a name.").max(100, "Keep the name under 100 characters."),
  definition: z.unknown(),
  enabled: z.boolean(),
});
export type SaveWorkflowInput = z.infer<typeof saveWorkflowSchema>;

export const setWorkflowEnabledSchema = z.object({ workflowId: guidSchema, enabled: z.boolean() });

export const templateSlugSchema = z.string().regex(/^[a-z0-9-]{1,60}$/);
