import { describe, expect, it } from "bun:test";
import { createEmailPreferenceRoutes, POSTHOG_WEBHOOK_TOKEN_HEADER } from "@/modules/email-preferences/routes";
import type { UnsubscribeResult } from "@/modules/email-preferences/unsubscribe";

const SECRET = "a-long-enough-test-secret";
const EMAIL = "streamer@gmail.com";

function setup(result: UnsubscribeResult | Error = "recorded", secret: string | null = SECRET) {
  const calls: { email: string; category: string }[] = [];
  const routes = createEmailPreferenceRoutes({
    secret: secret ?? undefined,
    recordUnsubscribe: async (input) => {
      calls.push(input);
      if (result instanceof Error) throw result;
      return result;
    },
  });
  const post = (body: unknown, token: string | null = SECRET) =>
    routes.request("/email-unsubscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { [POSTHOG_WEBHOOK_TOKEN_HEADER]: token } : {}) },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  return { calls, post };
}

describe("POST /email-unsubscribe", () => {
  it("answers 404 while no secret is configured", async () => {
    const { calls, post } = setup("recorded", null);
    expect((await post({ email: EMAIL, category: "$all" })).status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it("refuses a missing or wrong token before reading the body", async () => {
    const { calls, post } = setup();
    expect((await post({ email: EMAIL, category: "$all" }, null)).status).toBe(401);
    expect((await post({ email: EMAIL, category: "$all" }, "wrong-secret-value-here")).status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it("rejects a body that is not JSON or has no valid email", async () => {
    const { calls, post } = setup();
    expect((await post("not json")).status).toBe(400);
    expect((await post({ email: "not-an-email", category: "$all" })).status).toBe(400);
    expect((await post({ email: EMAIL })).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("records the unsubscribe with the parsed values", async () => {
    const { calls, post } = setup("recorded");
    const response = await post({ email: EMAIL, category: "product_news", extra: "dropped" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: "recorded" });
    expect(calls).toEqual([{ email: EMAIL, category: "product_news" }]);
  });

  it("answers 202 for an ignored category or an unknown account", async () => {
    expect((await setup("ignored").post({ email: EMAIL, category: "setup_emails" })).status).toBe(202);
    expect((await setup("unknown_user").post({ email: EMAIL, category: "$all" })).status).toBe(202);
  });

  it("returns a generic 500 when saving fails", async () => {
    const response = await setup(new Error("db down: internal detail")).post({ email: EMAIL, category: "$all" });
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("internal detail");
  });
});
