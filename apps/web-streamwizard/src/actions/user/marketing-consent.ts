"use server";

import { revalidatePath } from "next/cache";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { saveMarketingConsent } from "@repo/supabase/queries/users/marketing-consents";
import { reportActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { MARKETING_EMAIL_WORDING } from "@/lib/marketing/consent-wording";
import { syncMarketingEmailOptOut } from "@/lib/marketing/email-opt-out";
import { trackMarketingConsent } from "@/lib/tracking/track";
import { marketingConsentSchema, type MarketingConsentInput } from "@/schemas/marketing-consent";

// Saves the account's answer on marketing email and mirrors it to PostHog,
// which only mails accounts whose person says yes, and to PostHog's email
// opt-out list, so an unsubscribe link and this switch stay in step. The table gives users no
// write access, so the service role writes it, for the session user only.
export async function saveMarketingEmailConsent(
  input: MarketingConsentInput,
): Promise<{ success: boolean; error?: string }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: "You're signed out. Sign in and try again." };
  const parsed = marketingConsentSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "That didn't save. Try again?" };

  try {
    const saved = await saveMarketingConsent(supabaseAdmin, ctx.user.id, {
      emailOptIn: parsed.data.emailOptIn,
      source: parsed.data.source,
      wordingVersion: MARKETING_EMAIL_WORDING.version,
    });
    await trackMarketingConsent(
      { id: ctx.user.id, email: ctx.user.email },
      { optedIn: saved.email_opt_in, answeredAt: saved.answered_at, source: parsed.data.source },
    );
    await syncMarketingEmailOptOut({ id: ctx.user.id, email: ctx.user.email }, saved.email_opt_in);
    revalidatePath("/dashboard", "layout");
    return { success: true };
  } catch (error) {
    reportActionError(error, "marketing-consent.save", { userId: ctx.user.id });
    return { success: false, error: "That didn't save. Try again?" };
  }
}
