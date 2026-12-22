import { describe, expect, it } from "bun:test";
import { inactivityMessaging, inactivityWarningEmail } from "./inactivity-email";

describe("inactivityMessaging", () => {
  const configured = { POSTHOG_API_HOST: "https://eu.posthog.com", POSTHOG_PROJECT_ID: "7", POSTHOG_MESSAGING_API_KEY: "key" };

  it("is off unless switched on", () => {
    expect(inactivityMessaging(configured)).toBeNull();
    expect(inactivityMessaging({ ...configured, INACTIVE_ACCOUNT_DELETION_ENABLED: "false" })).toBeNull();
  });

  it("stays off without a way to send email, also when switched on", () => {
    const on = { ...configured, INACTIVE_ACCOUNT_DELETION_ENABLED: "true" as const };
    expect(inactivityMessaging({ ...on, POSTHOG_PROJECT_ID: undefined })).toBeNull();
    expect(inactivityMessaging({ ...on, POSTHOG_MESSAGING_API_KEY: undefined })).toBeNull();
    expect(inactivityMessaging(on)).toEqual({ host: "https://eu.posthog.com", projectId: "7", apiKey: "key" });
  });
});

describe("inactivityWarningEmail", () => {
  const email = inactivityWarningEmail({
    userId: "user-1",
    to: "streamer@example.com",
    lastActiveAt: new Date("2024-12-20T10:00:00.000Z"),
    deletionDueAt: new Date("2027-01-15T10:00:00.000Z"),
    webAppUrl: "https://streamwizard.org",
  });

  it("names the deletion date, the last activity and the way to keep the account", () => {
    expect(email.subject).toBe("Your StreamWizard account will be deleted on 15 January 2027");
    expect(email.text).toContain("since 20 December 2024");
    expect(email.text).toContain("https://streamwizard.org/login");
    expect(email.html).toContain('<a href="https://streamwizard.org/login">');
  });

  it("escapes text in the HTML version", () => {
    expect(email.html).not.toContain("haven't");
    expect(email.html).toContain("haven&#39;t");
  });

  it("uses one idempotency key per account and due date", () => {
    expect(email.idempotencyKey).toBe("inactivity-warning:user-1:2027-01-15");
    expect(email.distinctId).toBe("user-1");
    expect(email.to).toBe("streamer@example.com");
  });
});
