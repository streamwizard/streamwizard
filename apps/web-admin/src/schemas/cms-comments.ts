import { z } from "zod";

// The text a comment on a draft quotes, from the editor to the database and back.

/** How much of the selected text a comment keeps. The database has the same limit. */
export const QUOTE_MAX = 300;
/** How much of the text on each side goes along, to know the place again. */
export const QUOTE_BESIDE = 40;

const placeSchema = z.object({
  /** The text right before and after it. */
  before: z.string().max(QUOTE_BESIDE),
  after: z.string().max(QUOTE_BESIDE),
  /** How often the post had this text. */
  count: z.number().int().min(1).max(1_000_000),
  /** Only the start of what was selected. */
  cut: z.boolean(),
});

export const commentQuoteSchema = placeSchema.extend({ text: z.string().trim().min(1).max(QUOTE_MAX) });

export type CommentQuote = z.infer<typeof commentQuoteSchema>;

/** A quote from the database. One without a place we can read still shows, and is found when its words are enough. */
export function storedQuote(text: string | null, place: unknown): CommentQuote | null {
  if (text === null) return null;
  const { data } = placeSchema.safeParse(place);
  return { text, ...(data ?? { before: "", after: "", count: 1, cut: false }) };
}
