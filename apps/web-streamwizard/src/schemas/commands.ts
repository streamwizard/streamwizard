import { BUILTIN_IDS } from "@repo/commands/builtins";
import { TypedCommandSchema } from "@repo/commands/schema";
import { guidSchema } from "@repo/schemas/ids";
import { READY_MADE_IDS } from "@repo/workflows/templates/ready-made";
import { z } from "zod";

/** The Commands page's inputs (actions/commands). What a command itself can be is in @repo/commands. */

/** `id` null makes a new one, also for a default command that was never changed. */
export const saveCommandSchema = z.object({
  id: guidSchema.nullable(),
  command: TypedCommandSchema,
  /** The `updatedAt` of the command that was changed: a save never undoes a newer one. Older tabs don't send it. */
  expectedUpdatedAt: z.iso.datetime({ offset: true }).nullish(),
  /** The browser's, for a workflow made along with it. */
  timeZone: z.string().max(64),
});

/** The switch: of a saved command, or of a default command that has nothing saved yet. */
export const switchCommandSchema = z.union([
  z.object({ id: guidSchema, enabled: z.boolean() }),
  z.object({ builtin: z.enum(BUILTIN_IDS), enabled: z.literal(true) }),
]);

/** A ready-made command that is a workflow. `enabled`: also switch it on. */
export const readyMadeSchema = z.object({ id: z.enum(READY_MADE_IDS), enabled: z.boolean(), timeZone: z.string().max(64) });

export const commandIdSchema = guidSchema;
export const commandIdsSchema = z.array(guidSchema).min(1).max(1000);
