import { afterEach, describe, expect, it, mock } from "bun:test";

const env: Record<string, string | undefined> = {
  POSTHOG_API_HOST: "https://eu.posthog.com",
  POSTHOG_PROJECT_ID: "12345",
  POSTHOG_MESSAGING_API_KEY: "test-messaging-key",
};
mock.module("@/lib/env", () => ({ env }));

const { syncMarketingEmailOptOut } = await import("./email-opt-out");

const realFetch = globalThis.fetch;
const requests: { url: string; body: unknown }[] = [];

function stubFetch(status = 200) {
  requests.length = 0;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    requests.push({ url, body: JSON.parse(String(init?.body)) });
    return new Response(null, { status });
  }) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  env.POSTHOG_PROJECT_ID = "12345";
});

describe("syncMarketingEmailOptOut", () => {
  it("adds the address to the opt-out list on a no and removes it on a yes", async () => {
    stubFetch();
    await syncMarketingEmailOptOut({ id: "u1", email: "streamer@gmail.com" }, false);
    await syncMarketingEmailOptOut({ id: "u1", email: "streamer@gmail.com" }, true);
    expect(requests.map((r) => r.url)).toEqual([
      "https://eu.posthog.com/api/projects/12345/messaging_preferences/add_opt_out",
      "https://eu.posthog.com/api/projects/12345/messaging_preferences/remove_opt_out",
    ]);
    expect(requests[0]?.body).toEqual({ identifier: "streamer@gmail.com", category_key: "product_news" });
  });

  it("does nothing without an email or without the PostHog config", async () => {
    stubFetch();
    await syncMarketingEmailOptOut({ id: "u1", email: null }, false);
    env.POSTHOG_PROJECT_ID = undefined;
    await syncMarketingEmailOptOut({ id: "u1", email: "streamer@gmail.com" }, false);
    expect(requests).toHaveLength(0);
  });

  it("swallows a failed call so the saved answer stands", async () => {
    stubFetch(500);
    await expect(syncMarketingEmailOptOut({ id: "u1", email: "streamer@gmail.com" }, false)).resolves.toBeUndefined();
  });
});
