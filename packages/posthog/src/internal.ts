const INTERNAL_EMAIL_DOMAINS = ["amrio.nl"];

// Whether an account is one of ours, judged by its email domain. An event only
// gets the resulting flag. The address itself is on the account's profile in
// PostHog, which the server fills for our emails (PersonUpdate in server.ts).
export function isInternalEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const address = email.toLowerCase();
  return INTERNAL_EMAIL_DOMAINS.some((domain) => address.endsWith(`@${domain}`));
}
