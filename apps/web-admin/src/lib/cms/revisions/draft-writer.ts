import { z } from "zod";
import { guidSchema } from "@repo/schemas/ids";

const writerSchema = z.object({ draft_saved_by: guidSchema.nullable() });

/**
 * Who last changed the draft. Undefined when the row doesn't store it:
 * `updated_by` isn't it, because more than a save touches that.
 */
export function draftWriter(row: object): string | null | undefined {
  return writerSchema.safeParse(row).data?.draft_saved_by;
}
