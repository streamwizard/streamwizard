"use server";

import { recordSetupBlockerDismissal, saveSetupBlockerAnswer } from "@repo/supabase/queries/users/setup-blocker";
import { reportActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { track } from "@/lib/tracking/track";
import { setupBlockerAnswerSchema } from "@/schemas/setup-blocker";

/**
 * The setup checklist's "what's kept you from getting an overlay on stream?"
 * card. The answer is stored with the account (RLS: their own row only) and
 * counted in PostHog by its choice alone; typed details never leave the
 * database. Both return false on any failure, and the card just closes.
 */

export async function answerSetupBlocker(input: unknown): Promise<boolean> {
  const ctx = await tryAuthContext();
  if (!ctx) return false;
  const parsed = setupBlockerAnswerSchema.safeParse(input);
  if (!parsed.success) return false;

  try {
    await saveSetupBlockerAnswer(ctx.supabase, ctx.user.id, parsed.data.answer, parsed.data.details);
    await track(
      "setup_blocker_answered",
      { answer: parsed.data.answer, has_details: parsed.data.details !== null },
      ctx.user,
    );
    return true;
  } catch (error) {
    reportActionError(error, "actions/user/setup-blocker");
    return false;
  }
}

export async function dismissSetupBlocker(): Promise<boolean> {
  const ctx = await tryAuthContext();
  if (!ctx) return false;

  try {
    const dismissCount = await recordSetupBlockerDismissal(ctx.supabase, ctx.user.id);
    await track("setup_blocker_dismissed", { dismiss_count: dismissCount }, ctx.user);
    return true;
  } catch (error) {
    reportActionError(error, "actions/user/setup-blocker");
    return false;
  }
}
