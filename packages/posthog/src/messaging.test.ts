import { describe, expect, it } from "bun:test";
import { EMAIL_CATEGORY, sendTransactionalEmail, setMarketingEmailOptOut } from "./messaging";

function recorder(status = 200) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchStub = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(null, { status });
  }) as unknown as typeof fetch;
  return { calls, fetchStub };
}

describe("setMarketingEmailOptOut", () => {
  it("opts the address out of the marketing category only", async () => {
    const { calls, fetchStub } = recorder();
    await setMarketingEmailOptOut(
      { host: "https://eu.posthog.com/", projectId: "1", apiKey: "key", fetch: fetchStub },
      "streamer@example.com",
      true,
    );
    expect(calls[0]?.url).toBe("https://eu.posthog.com/api/projects/1/messaging_preferences/add_opt_out");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      identifier: "streamer@example.com",
      category_key: EMAIL_CATEGORY.marketing,
    });
    expect((calls[0]?.init.headers as Record<string, string>).Authorization).toBe("Bearer key");
  });

  it("removes the opt-out when the account says yes again", async () => {
    const { calls, fetchStub } = recorder();
    await setMarketingEmailOptOut({ host: "https://eu.posthog.com", projectId: "1", apiKey: "k", fetch: fetchStub }, "a@b.c", false);
    expect(calls[0]?.url.endsWith("/messaging_preferences/remove_opt_out")).toBe(true);
  });

  it("throws with the status, never the key, when PostHog refuses", async () => {
    const { fetchStub } = recorder(403);
    const call = setMarketingEmailOptOut({ host: "https://eu.posthog.com", projectId: "1", apiKey: "secret-key", fetch: fetchStub }, "a@b.c", true);
    await expect(call).rejects.toThrow("status 403");
    await expect(call).rejects.not.toThrow("secret-key");
  });
});

describe("sendTransactionalEmail", () => {
  const email = {
    templateKey: "inactivity-warning",
    to: "streamer@example.com",
    subject: "Subject",
    html: "<p>Hi</p>",
    text: "Hi",
    distinctId: "user-1",
    idempotencyKey: "inactivity-warning:user-1:2026-12-16",
  };

  it("posts the rendered email with an idempotency key", async () => {
    const { calls, fetchStub } = recorder(202);
    await sendTransactionalEmail({ host: "https://eu.posthog.com/", projectId: "7", apiKey: "key", fetch: fetchStub }, email);
    expect(calls[0]?.url).toBe("https://eu.posthog.com/api/projects/7/messaging/send/email/");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer key");
    expect(headers["Idempotency-Key"]).toBe(email.idempotencyKey);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      template_key: "inactivity-warning",
      to: email.to,
      subject: email.subject,
      html: email.html,
      text: email.text,
      tracking: false,
      distinct_id: "user-1",
    });
  });

  it("throws with the status, never the key or the address", async () => {
    const { fetchStub } = recorder(400);
    const call = sendTransactionalEmail({ host: "https://eu.posthog.com", projectId: "7", apiKey: "secret-key", fetch: fetchStub }, email);
    await expect(call).rejects.toThrow("status 400");
    await expect(call).rejects.not.toThrow("secret-key");
    await expect(call).rejects.not.toThrow("streamer@example.com");
  });
});
