import type { z } from "zod";
import { updateUserPreferences } from "@/actions/user/settings";
import { requestOrFail } from "@/lib/actions/guard-request";
import type { userPreferencesSchema } from "@/schemas/user-preferences";

/**
 * Saves the preferences. Resolves only once they are stored and rejects with
 * the message to show otherwise, which is what `toast.promise` goes by.
 */
export async function saveUserPreferences(values: z.infer<typeof userPreferencesSchema>): Promise<void> {
  const { error } = await requestOrFail(
    () => updateUserPreferences(values),
    (message) => ({ success: false, error: message }),
    "We didn't get an answer. Your choices are still here, so save again once you're back online.",
  );
  if (error) throw new Error(error);
}
