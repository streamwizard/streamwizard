import { z } from "zod";

/** Quotes: what the dashboard and the workflow engine both have to know. The database has the same limits (migration quotes). */
export const QUOTE_LIMITS = { quotes: 1000, text: 400, game: 100 } as const;

/** One line, without the quotation marks somebody put around all of it: the bot adds its own. */
export function cleanQuote(typed: string): string {
  const text = typed.replace(/\s+/g, " ").trim();
  return /^(["“”]).+(["“”])$/.test(text) && !/["“”]/.test(text.slice(1, -1)) ? text.slice(1, -1).trim() : text;
}

export const QuoteTextSchema = z
  .string()
  .overwrite(cleanQuote)
  .min(1, "Type the quote.")
  .max(QUOTE_LIMITS.text, `Keep it under ${QUOTE_LIMITS.text} characters.`);

const DAY = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

/** "2026-12-29" as people read it: "29 Dec 2026". It is a day, so no timezone may move it. */
export const quoteDay = (date: string): string => DAY.format(new Date(`${date}T00:00:00Z`));
