import { guidSchema } from "@repo/schemas/ids";
import { z } from "zod";

/** The maker reads it, so it has to say something. */
const reviewNoteSchema = z.string().trim().min(5, "Tell the maker why, in a few words.").max(500, "Keep it under 500 characters.");

/** `submissionId` is the one the admin looked at: a newer one is not decided on. */
export const approveSharedSchema = z.object({ id: guidSchema, submissionId: guidSchema });
export const refuseSharedSchema = approveSharedSchema.extend({ note: reviewNoteSchema });
export const takeDownSharedSchema = z.object({ id: guidSchema, note: reviewNoteSchema });
