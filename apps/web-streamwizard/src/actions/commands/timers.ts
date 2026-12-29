"use server";

import { TIMER_LIMITS } from "@repo/schemas/chat-timers";
import { type ChatTimerValues, deleteChatTimer, saveChatTimer, type SavedTimer, switchChatTimer } from "@repo/supabase/queries/commands/chat-timers";
import { revalidatePath } from "next/cache";
import { ActionError, toActionError, zodErrorMessage } from "@/lib/action-error";
import { type AuthContext, tryAuthContext } from "@/lib/auth";
import { SIGNED_OUT } from "@/lib/workflows/new-workflow";
import { saveTimerSchema, switchTimerSchema, timerIdSchema } from "@/schemas/timers";

/** The timers of the Timers tab. The workflow engine says their messages. */

type Result = { success: boolean; error: string | null };

const GONE = "That timer is already gone. Refresh the page.";
const NOT_SAVED: Record<Exclude<SavedTimer, "saved">, string> = {
  full: `You have ${TIMER_LIMITS.timers} timers, the most you can have. Delete one to add another.`,
  taken: "You already have a timer with that name. Pick another name.",
  missing: GONE,
};

async function change(tag: string, failed: string, work: (ctx: AuthContext) => Promise<void>): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  try {
    await work(ctx);
    revalidatePath("/dashboard/commands/timers");
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, tag, failed) };
  }
}

export async function saveTimer(input: { id: string | null; timer: ChatTimerValues }): Promise<Result> {
  return change("timers.save", "Couldn't save that timer. Try again in a minute.", async ({ supabase, user }) => {
    const parsed = saveTimerSchema.safeParse(input);
    if (!parsed.success) throw new ActionError(zodErrorMessage(parsed.error, "Check the timer."));
    const saved = await saveChatTimer(supabase, user.id, parsed.data.id, parsed.data.timer);
    if (saved !== "saved") throw new ActionError(NOT_SAVED[saved]);
  });
}

export async function switchTimer(input: { id: string; enabled: boolean }): Promise<Result> {
  return change("timers.switch", "Couldn't switch that timer. Try again in a minute.", async ({ supabase, user }) => {
    const parsed = switchTimerSchema.safeParse(input);
    if (!parsed.success || !(await switchChatTimer(supabase, user.id, { id: parsed.data.id }, parsed.data.enabled))) throw new ActionError(GONE);
  });
}

export async function deleteTimer(timerId: string): Promise<Result> {
  return change("timers.delete", "Couldn't delete that timer. Try again in a minute.", async ({ supabase, user }) => {
    const parsed = timerIdSchema.safeParse(timerId);
    if (!parsed.success || !(await deleteChatTimer(supabase, user.id, parsed.data))) throw new ActionError(GONE);
  });
}
