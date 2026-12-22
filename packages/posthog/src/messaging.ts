// PostHog Workflows email categories and the opt-out list behind them.
//
// Setup emails and marketing emails sit in separate categories, so leaving
// one keeps the other. Both are PostHog "marketing" categories, which is only
// how PostHog decides whether the unsubscribe link works: setup emails carry
// no offers.
export const EMAIL_CATEGORY = {
  setup: "setup_emails",
  marketing: "product_news",
} as const;

// The category value PostHog reports when someone leaves every marketing
// email at once.
export const ALL_MARKETING_CATEGORY = "$all";

export interface MessagingConfig {
  // PostHog's app host (https://eu.posthog.com), not the ingestion host.
  host: string;
  projectId: string;
  // A project secret key with the hog_flow:write scope (what the opt-out
  // endpoints require).
  apiKey: string;
  fetch?: typeof fetch;
}

// Puts the address on, or takes it off, the opt-out list for marketing email,
// so the answer in our database and PostHog's list always agree. Taking it off
// also lifts an opt-out from all marketing email (PostHog's rule), while the
// setup email category stays as the person left it.
//
// Throws on a failed call, with the status only: the caller reports it.
export async function setMarketingEmailOptOut(
  config: MessagingConfig,
  email: string,
  optedOut: boolean,
): Promise<void> {
  const path = optedOut ? "add_opt_out" : "remove_opt_out";
  const url = `${config.host.replace(/\/$/, "")}/api/projects/${encodeURIComponent(config.projectId)}/messaging_preferences/${path}`;
  const response = await (config.fetch ?? fetch)(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: email, category_key: EMAIL_CATEGORY.marketing }),
  });
  if (!response.ok) throw new Error(`PostHog ${path} failed with status ${response.status}`);
}
