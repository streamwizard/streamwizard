import { ALL_MARKETING_CATEGORY, EMAIL_CATEGORY } from "@repo/posthog/messaging";
import { syncMarketingConsent } from "@repo/posthog/server";
import { saveMarketingConsent } from "@repo/supabase/queries/users/marketing-consents";

// An unsubscribe link in a PostHog email lands here, so the answer in our
// marketing_consents table follows what the person did in their inbox.
// Leaving only the setup emails changes nothing on our side: that answer
// lives in PostHog's own opt-out list for that category.

type ConsentClient = Parameters<typeof saveMarketingConsent>[0];

export type UnsubscribeResult = "recorded" | "ignored" | "unknown_user";

// Postgres foreign key violation: the account no longer exists.
const FOREIGN_KEY_VIOLATION = "23503";

export function leavesMarketingEmail(category: string): boolean {
  return category === ALL_MARKETING_CATEGORY || category === EMAIL_CATEGORY.marketing;
}

export async function recordEmailUnsubscribe(
  client: ConsentClient,
  input: { userId: string; category: string },
): Promise<UnsubscribeResult> {
  if (!leavesMarketingEmail(input.category)) return "ignored";
  try {
    const saved = await saveMarketingConsent(client, input.userId, {
      emailOptIn: false,
      source: "email_unsubscribe",
      wordingVersion: "unsubscribe-link",
    });
    syncMarketingConsent(input.userId, { optedIn: false, answeredAt: saved.answered_at, source: "email_unsubscribe" });
    return "recorded";
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === FOREIGN_KEY_VIOLATION) return "unknown_user";
    throw error;
  }
}
