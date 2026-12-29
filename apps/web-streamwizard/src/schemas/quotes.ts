import { guidSchema } from "@repo/schemas/ids";
import { QUOTE_LIMITS, QuoteTextSchema } from "@repo/schemas/quotes";
import { z } from "zod";

/** The Quotes tab's inputs (actions/commands/quotes.ts). `id` null makes a new one. */
export const saveQuoteSchema = z.object({
  id: guidSchema.nullable(),
  text: QuoteTextSchema,
  game: z.string().trim().max(QUOTE_LIMITS.game, `Keep the game under ${QUOTE_LIMITS.game} characters.`),
  date: z.iso.date("Pick a date."),
});

export const quoteIdSchema = guidSchema;
