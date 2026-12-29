import { cleanQuote, QUOTE_LIMITS, quoteDay, QuoteTextSchema } from "@repo/schemas/quotes";
import type { Quote } from "@repo/supabase/queries/quotes/quotes";
import { quoteGet, quoteRemove, quoteSave } from "@repo/workflows/catalog/quote";
import { pathEdgeKind } from "@repo/workflows/definition/schema";
import { cutText } from "@repo/workflows/lib/text";
import { localClock } from "@repo/workflows/schedule/schedule";
import { stepText } from "../twitch/text";
import { defineHandler, type StepInput } from "../types";

/** "12" or "#12", else null. More digits than a quote can have is no number of one. */
const numberFrom = (typed: string): number | null => (/^#?\d{1,9}$/.test(typed) ? Number(typed.replace("#", "")) : null);

const valuesOf = ({ number, text, game, quoted_on }: Quote) => {
  const date = quoteDay(quoted_on);
  return { number, text, game, date, gameAndDate: [game, date].filter(Boolean).join(" | ") };
};
const NO_VALUES = { number: null, text: "", game: "", date: "", gameAndDate: "" };

export const quoteGetHandler = defineHandler(quoteGet, async ({ config, scope, ctx, services }) => {
  const find = stepText(config.find, scope, false, 200).trim();
  const number = numberFrom(find);
  const quote = await (number === null ? services.quotes.random(ctx.userId, find) : services.quotes.get(ctx.userId, number));
  if (!quote) return { ok: true, message: find ? `No quote for "${find}"` : "There are no quotes yet", outputs: NO_VALUES, way: pathEdgeKind("missing") };
  return { ok: true, message: `Quote ${quote.number}`, outputs: valuesOf(quote), way: pathEdgeKind("done") };
});

/** The game on the channel now. A quote is saved without it when Twitch doesn't say. */
async function gameNow({ ctx, services }: Pick<StepInput<unknown>, "ctx" | "services">): Promise<string> {
  const channel = await services.twitch(ctx.broadcasterId).channels.getChannelInformation(ctx.broadcasterId).catch(() => undefined);
  return cutText(channel?.game_name ?? "", QUOTE_LIMITS.game);
}

export const quoteSaveHandler = defineHandler(quoteSave, async ({ config, scope, ctx, services }) => {
  // One more than fits, so a text that is too long isn't saved with its end cut off.
  const typed = stepText(config.text, scope, false, 500, 500);
  const parsed = QuoteTextSchema.safeParse(typed);
  const notSaved = (outcome: string, message: string) => ({ ok: true as const, message, outputs: { number: null, text: cleanQuote(typed) }, way: pathEdgeKind(outcome) });
  if (!parsed.success) return notSaved("refused", parsed.error.issues[0]?.message ?? "That can't be a quote.");
  const quote = await services.quotes.add(
    ctx.userId,
    { text: parsed.data, game: await gameNow({ ctx, services }), quoted_on: localClock(new Date(), scope.timeZone ?? "UTC").date },
    ctx.idempotencyKey,
  );
  if (quote === "full") return notSaved("full", `You have ${QUOTE_LIMITS.quotes} quotes, and that's the most there can be.`);
  return { ok: true, message: `Saved quote ${quote.number}`, outputs: { number: quote.number, text: quote.text }, way: pathEdgeKind("done") };
});

export const quoteRemoveHandler = defineHandler(quoteRemove, async ({ config, scope, ctx, services }) => {
  const typed = stepText(config.number, scope, false, 200).trim();
  const number = numberFrom(typed);
  const isRemoved = number !== null && (await services.quotes.remove(ctx.userId, number));
  const outputs = { number: number === null ? typed : String(number) };
  if (!isRemoved) return { ok: true, message: `There's no quote ${typed}`, outputs, way: pathEdgeKind("missing") };
  return { ok: true, message: `Removed quote ${number}`, outputs, way: pathEdgeKind("done") };
});
