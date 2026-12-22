import { ALL_MARKETING_CATEGORY, EMAIL_CATEGORY } from "@repo/posthog/messaging";
import { syncMarketingConsent } from "@repo/posthog/server";
import { listAccountIdsByEmail, saveMarketingConsent } from "@repo/supabase/queries/users/marketing-consents";

// An unsubscribe link in a PostHog email lands here, so the answer in our
// marketing_consents table follows what the person did in their inbox.
// Leaving only the setup emails changes nothing on our side: that answer
// lives in PostHog's own opt-out list for that category.

type ConsentClient = Parameters<typeof saveMarketingConsent>[0];

export type UnsubscribeResult = "recorded" | "ignored" | "unknown_user";

export function leavesMarketingEmail(category: string): boolean {
  return category === ALL_MARKETING_CATEGORY || category === EMAIL_CATEGORY.marketing;
}

// The opt-out belongs to the address, so every account using it gets a no.
export async function recordEmailUnsubscribe(
  client: ConsentClient,
  input: { email: string; category: string },
): Promise<UnsubscribeResult> {
  if (!leavesMarketingEmail(input.category)) return "ignored";
  const accountIds = await listAccountIdsByEmail(client, input.email);
  if (accountIds.length === 0) return "unknown_user";
  for (const accountId of accountIds) {
    const saved = await saveMarketingConsent(client, accountId, {
      emailOptIn: false,
      source: "email_unsubscribe",
      wordingVersion: "unsubscribe-link",
    });
    syncMarketingConsent(accountId, { optedIn: false, answeredAt: saved.answered_at, source: "email_unsubscribe" });
  }
  return "recorded";
}
