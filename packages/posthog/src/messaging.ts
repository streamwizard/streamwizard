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

export interface TransactionalEmail {
  // Names the email, so PostHog groups its sends. Letters, digits, - and _.
  templateKey: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  // The account the email is about, so PostHog lists it on that person.
  distinctId?: string;
  // PostHog drops a second send with the same key, so a retried call never
  // mails twice.
  idempotencyKey: string;
}

// Sends an email we rendered ourselves through PostHog's transactional email
// API. For service notices only (account deletion warnings): transactional
// email skips every opt-out list, so it must never carry offers.
//
// Needs a key with the transactional_email:write scope (hog_flow:write also
// works). Resolves once PostHog has queued the email (202); it refuses an
// address it can't reach. Throws on a failed call, with the status only: the
// caller reports it.
export async function sendTransactionalEmail(config: MessagingConfig, email: TransactionalEmail): Promise<void> {
  const url = `${config.host.replace(/\/$/, "")}/api/projects/${encodeURIComponent(config.projectId)}/messaging/send/email/`;
  const response = await (config.fetch ?? fetch)(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": email.idempotencyKey,
    },
    body: JSON.stringify({
      template_key: email.templateKey,
      to: email.to,
      subject: email.subject,
      html: email.html,
      text: email.text,
      // No open pixel and no rewritten links: we don't track who reads a
      // service email. PostHog turns both on when this is left out.
      tracking: false,
      ...(email.distinctId ? { distinct_id: email.distinctId } : {}),
    }),
  });
  if (!response.ok) throw new Error(`PostHog transactional email failed with status ${response.status}`);
}
