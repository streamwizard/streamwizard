"use server";
import { updateUserPreferences as _updateUserPreferences } from "@repo/supabase/queries/users/user";
import { userPreferencesSchema } from "@/schemas/user-preferences";
import { revalidatePath, revalidateTag } from "next/cache";
import { z } from "zod";
import { reportActionError, toActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { SHOWCASE_CLIPS_TAG } from "@/lib/public/showcase-clips-tag";
import { track } from "@/lib/tracking/track";
import { parseSessionId } from "@repo/posthog/server";

type UserPreferences = z.infer<typeof userPreferencesSchema>;

const NOT_SAVED = "Couldn't save your preferences. Try again?";

export async function updateUserPreferences(formData: UserPreferences) {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: "You're signed out. Log in again, then save." };
  const parsed = userPreferencesSchema.safeParse(formData);
  if (!parsed.success) return { success: false, error: NOT_SAVED };

  try {
    await _updateUserPreferences(ctx.supabase, ctx.user.id, parsed.data);
    // Off takes their clips away right away. On may wait for the hourly refresh.
    if (parsed.data.show_clips_publicly === false) revalidateTag(SHOWCASE_CLIPS_TAG, { expire: 0 });
    // The sidebar and the page they land on go by it.
    if (parsed.data.show_stream_stats !== undefined) revalidatePath("/dashboard", "layout");
    await track("preferences_saved", parsed.data, ctx.user);
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "settings.save-preferences", NOT_SAVED) };
  }
}

// Persists in-progress onboarding values without marking onboarding as
// complete — used before navigating away for the Discord OAuth round trip,
// since the wizard's step/values otherwise only live in client state and
// would be lost when the browser leaves the page.
export async function saveOnboardingProgress(preferences: Partial<UserPreferences>) {
  const ctx = await tryAuthContext();
  if (!ctx) return false;
  const parsed = userPreferencesSchema.safeParse(preferences);
  if (!parsed.success) return false;

  try {
    await _updateUserPreferences(ctx.supabase, ctx.user.id, parsed.data);
    return true;
  } catch (error) {
    reportActionError(error, "onboarding.save-progress");
    return false;
  }
}

// `sessionId` is the browser's replay session (only sent after cookie
// consent), so the event lands on the recording of the wizard.
export async function completeOnboarding(preferences: UserPreferences, sessionId?: unknown) {
  const ctx = await tryAuthContext();
  if (!ctx) return false;
  const parsed = userPreferencesSchema.safeParse(preferences);
  if (!parsed.success) return false;

  try {
    await _updateUserPreferences(ctx.supabase, ctx.user.id, { ...parsed.data, onboarding_completed: true });
    await track(
      "onboarding_completed",
      {
        memes_enabled: parsed.data.memes_enabled,
        sync_clips_on_end: parsed.data.sync_clips_on_end,
        show_stream_stats: parsed.data.show_stream_stats,
      },
      ctx.user,
      { sessionId: parseSessionId(sessionId) },
    );
    return true;
  } catch (error) {
    reportActionError(error, "onboarding.complete");
    return false;
  }
}
