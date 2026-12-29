"use server";

import { QUOTE_LIMITS } from "@repo/schemas/quotes";
import { addQuote, deleteQuote as removeQuote, updateQuote } from "@repo/supabase/queries/quotes/quotes";
import { revalidatePath } from "next/cache";
import { ActionError, toActionError, zodErrorMessage } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { SIGNED_OUT } from "@/lib/workflows/new-workflow";
import { quoteIdSchema, saveQuoteSchema } from "@/schemas/quotes";

/** The quotes of the Quotes tab. Chat reads and adds them through the steps of a workflow. */

type Result = { success: boolean; error: string | null };

const PATH = "/dashboard/commands/quotes";
const GONE = "That quote is already gone. Refresh the page.";

/** `id` null adds one, and the database gives it its number. */
export async function saveQuote(input: { id: string | null; text: string; game: string; date: string }): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = saveQuoteSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: zodErrorMessage(parsed.error, "Check the quote.") };
  const { id, text, game, date } = parsed.data;
  const values = { text, game, quoted_on: date };
  try {
    if (id === null) {
      if ((await addQuote(ctx.supabase, ctx.user.id, values)) === "full") throw new ActionError(`You have ${QUOTE_LIMITS.quotes} quotes, the most you can have. Delete one to add another.`);
    } else if (!(await updateQuote(ctx.supabase, ctx.user.id, id, values))) throw new ActionError(GONE);
    revalidatePath(PATH);
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "quotes.save", "Couldn't save that quote. Try again in a minute.") };
  }
}

export async function deleteQuote(quoteId: string): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = quoteIdSchema.safeParse(quoteId);
  if (!parsed.success) return { success: false, error: GONE };
  try {
    if (!(await removeQuote(ctx.supabase, ctx.user.id, { id: parsed.data }))) throw new ActionError(GONE);
    revalidatePath(PATH);
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "quotes.delete", "Couldn't delete that quote. Try again in a minute.") };
  }
}
