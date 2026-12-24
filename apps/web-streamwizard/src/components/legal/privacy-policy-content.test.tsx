import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PrivacyPolicyContent } from "./privacy-policy-content";

// The policy exists twice, as the Normal and the Gen-Z tab. What we collect and
// how long we keep it has to be in both.

const { normal, genz } = PrivacyPolicyContent().props;
const text = (version: React.ReactNode) => renderToStaticMarkup(version).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").toLowerCase();

describe.each([["normal", text(normal)], ["Gen-Z", text(genz)]])("the %s privacy policy", (_name, policy) => {
  test("says what the diagnostics of the phone app hold and that only a tap sends them", () => {
    const section = policy.split("diagnostics from the phone app")[1] ?? "";
    for (const part of ["tap send", "phone model", "crash reports", "location", "gps route", "our team reads"]) expect(section).toContain(part);
  });

  test("names how long they stay (docs/compliance-workflows.md 1.3 has the same period)", () => {
    expect(policy).toMatch(/diagnostics (you|u) send from the phone app: (deleted|gone) 30 days after (you|u) send them/);
  });
});
