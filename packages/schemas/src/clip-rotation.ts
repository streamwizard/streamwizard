import { z } from "zod";
import { guidSchema, isTwitchClipId } from "./ids";

// What a clips widget sends with "which clip is next?". A bad cursor or list
// only costs the caller its place: the rotation starts over, and ids that
// aren't Twitch clip ids are dropped.

const MAX_EXCLUDED = 200;

export const clipCursorSchema = z
  .object({
    sort: z.string().max(32),
    sortValue: z.union([z.null(), z.number(), z.string().max(64)]),
    clipId: guidSchema,
  })
  .nullable()
  .catch(null);

/** Clips that played a short while ago, the last one last. */
export const excludedClipIdsSchema = z
  .array(z.unknown())
  .max(MAX_EXCLUDED * 5)
  .catch([])
  .transform((ids) => ids.filter(isTwitchClipId).slice(-MAX_EXCLUDED));
