import { reportError } from "@repo/sentry";
import { createClient } from "@repo/supabase/next/server";
import { getMarketingConsent } from "@repo/supabase/queries/users/marketing-consents";
import { MarketingConsentPrompt } from "./marketing-consent-prompt";

interface MarketingConsentGateProps {
  userId: string;
  // New accounts see the onboarding wizard first; the question waits until
  // it's done, so the two never stack.
  onboardingCompleted: boolean;
}

// Shows the marketing email question to accounts that never answered it.
// Rendered inside Suspense, so the dashboard never waits on this read.
export async function MarketingConsentGate({ userId, onboardingCompleted }: MarketingConsentGateProps) {
  if (!onboardingCompleted) return null;
  const supabase = await createClient();
  try {
    if (await getMarketingConsent(supabase, userId)) return null;
  } catch (error) {
    // Better to skip the question on this page view than to ask someone
    // who already answered.
    reportError(error, "marketing-consent.read", { userId });
    return null;
  }
  return <MarketingConsentPrompt />;
}
