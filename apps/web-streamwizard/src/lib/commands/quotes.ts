import type { Quote } from "@repo/supabase/queries/quotes/quotes";

/** The quotes with every typed word in the text or the game. A number is that one quote, like `!quote 12`. */
export function searchQuotes(quotes: readonly Quote[], typed: string): Quote[] {
  const search = typed.trim().toLowerCase();
  const number = /^#?(\d+)$/.exec(search)?.[1];
  const words = search.split(/\s+/);
  return quotes.filter((quote) => {
    const text = `${quote.text} ${quote.game}`.toLowerCase();
    return quote.number === Number(number) || words.every((word) => text.includes(word));
  });
}
