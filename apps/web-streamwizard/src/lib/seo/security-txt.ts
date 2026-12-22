import { absoluteUrl } from "@/lib/seo/seo";

/** Where security reports go (RFC 9116 `Contact`). */
const SECURITY_CONTACT = "mailto:support@streamwizard.org";
const SECURITY_POLICY = "https://github.com/streamwizard/streamwizard/blob/main/SECURITY.md";

/**
 * RFC 9116 asks for an `Expires` under a year out. The file is rendered at
 * build time, and we deploy far more often than this, so each deploy pushes
 * it forward.
 */
const EXPIRES_AFTER_DAYS = 180;

export function renderSecurityTxt(now: Date = new Date()): string {
  const expires = new Date(now.getTime() + EXPIRES_AFTER_DAYS * 24 * 60 * 60 * 1000);
  return [
    `Contact: ${SECURITY_CONTACT}`,
    `Expires: ${expires.toISOString()}`,
    `Policy: ${SECURITY_POLICY}`,
    "Preferred-Languages: en",
    `Canonical: ${absoluteUrl("/.well-known/security.txt")}`,
    "",
  ].join("\n");
}
