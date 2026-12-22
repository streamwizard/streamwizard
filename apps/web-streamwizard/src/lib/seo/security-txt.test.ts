import { describe, expect, test } from "bun:test";
import { renderSecurityTxt } from "@/lib/seo/security-txt";

describe("renderSecurityTxt", () => {
  const now = new Date("2026-12-16T00:00:00Z");
  const body = renderSecurityTxt(now);

  test("names the support mailbox as the contact", () => {
    expect(body).toContain("Contact: mailto:support@streamwizard.org\n");
  });

  test("expires less than a year out, as RFC 9116 asks", () => {
    const match = body.match(/^Expires: (.+)$/m);
    expect(match).not.toBeNull();
    const expires = new Date(match?.[1] ?? "");
    expect(expires.getTime()).toBeGreaterThan(now.getTime());
    expect(expires.getTime() - now.getTime()).toBeLessThan(365 * 24 * 60 * 60 * 1000);
  });

  test("points at its own canonical URL", () => {
    expect(body).toMatch(/^Canonical: https:\/\/.+\/\.well-known\/security\.txt$/m);
  });
});
