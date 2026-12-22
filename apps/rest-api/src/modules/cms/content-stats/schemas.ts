import { z } from "zod";
import { topLinkSchema } from "@repo/schemas/cms-stats";

// What PostHog's query endpoint answers: rows as arrays, in the order of the
// SELECT. Anyone can send events with the site's public key, so the values are
// checked like any other input. Pure.

const count = z.number().int().nonnegative();
const LONGEST_TARGET = 300;

export const postHogAnswerSchema = z.object({ results: z.array(z.unknown()) });

/** content_id, views, readers, finished, read_seconds */
export const readingRowSchema = z
  .tuple([z.guid(), count, count, count, count.nullable()])
  .transform(([contentId, views, readers, finished, readSeconds]) => ({
    contentId,
    views,
    readers,
    finished,
    readSeconds,
  }));

/** content_id, link_type, target, clicks */
export const linkRowSchema = z
  .tuple([
    z.guid(),
    topLinkSchema.shape.type,
    z
      .string()
      .min(1)
      .transform((target) => target.slice(0, LONGEST_TARGET)),
    topLinkSchema.shape.clicks,
  ])
  .transform(([contentId, type, target, clicks]) => ({ contentId, link: { type, target, clicks } }));

export type ReadingRow = z.infer<typeof readingRowSchema>;
export type LinkRow = z.infer<typeof linkRowSchema>;
