import { setMarketingEmailOptOut } from "@repo/posthog/messaging";
import { reportError } from "@repo/sentry";
import { env } from "@/lib/env";

// Keeps PostHog's email opt-out list in step with the answer saved in our
// table: a no puts the address on the list, a yes takes it off again (also
// after an earlier unsubscribe link). A failure is reported and the saved
// answer stands; PostHog Workflows also checks the person property, so a
// missed list update never mails someone who said no.
export async function syncMarketingEmailOptOut(account: { id: string; email?: string | null }, optedIn: boolean) {
  if (!account.email || !env.POSTHOG_PROJECT_ID || !env.POSTHOG_MESSAGING_API_KEY) return;
  try {
    await setMarketingEmailOptOut(
      { host: env.POSTHOG_API_HOST, projectId: env.POSTHOG_PROJECT_ID, apiKey: env.POSTHOG_MESSAGING_API_KEY },
      account.email,
      !optedIn,
    );
  } catch (error) {
    reportError(error, "marketing-consent.opt-out-sync", { userId: account.id });
  }
}
