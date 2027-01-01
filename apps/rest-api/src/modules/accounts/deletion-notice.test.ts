import { describe, expect, it } from "bun:test";
import { noticeMessaging } from "./deletion-notice";

describe("noticeMessaging", () => {
  const configured = { POSTHOG_API_HOST: "https://eu.posthog.com", POSTHOG_PROJECT_ID: "7", POSTHOG_MESSAGING_API_KEY: "key" };

  it("is off without a way to send email", () => {
    expect(noticeMessaging({ ...configured, POSTHOG_PROJECT_ID: undefined })).toBeNull();
    expect(noticeMessaging({ ...configured, POSTHOG_MESSAGING_API_KEY: undefined })).toBeNull();
  });

  it("is on with both PostHog settings", () => {
    expect(noticeMessaging(configured)).toEqual({ host: "https://eu.posthog.com", projectId: "7", apiKey: "key" });
  });
});
