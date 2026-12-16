import { describe, expect, it } from "bun:test";
import { createEmailPreferenceRoutes, POSTHOG_WEBHOOK_TOKEN_HEADER } from "@/modules/email-preferences/routes";
import type { UnsubscribeResult } from "@/modules/email-preferences/unsubscribe";

const SECRET = "a-long-enough-test-secret";
const USER_ID = "7f8c1c2e-6d3a-4b1e-9f0a-2c4d5e6f7a8b";

function setup(result: UnsubscribeResult | Error = "recorded", secret: string | null = SECRET) {
  const calls: { userId: string; category: string }[] = [];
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
    expect((await post({ distinct_id: USER_ID, category: "$all" })).status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it("refuses a missing or wrong token before reading the body", async () => {
    const { calls, post } = setup();
    expect((await post({ distinct_id: USER_ID, category: "$all" }, null)).status).toBe(401);
    expect((await post({ distinct_id: USER_ID, category: "$all" }, "wrong-secret-value-here")).status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it("rejects a body that is not JSON or has no account id", async () => {
    const { calls, post } = setup();
    expect((await post("not json")).status).toBe(400);
    expect((await post({ distinct_id: "someone@example.org", category: "$all" })).status).toBe(400);
    expect((await post({ distinct_id: USER_ID })).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("records the unsubscribe with the parsed values", async () => {
    const { calls, post } = setup("recorded");
    const response = await post({ distinct_id: USER_ID, category: "product_news", extra: "dropped" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: "recorded" });
    expect(calls).toEqual([{ userId: USER_ID, category: "product_news" }]);
  });

  it("answers 202 for an ignored category or an unknown account", async () => {
    expect((await setup("ignored").post({ distinct_id: USER_ID, category: "setup_emails" })).status).toBe(202);
    expect((await setup("unknown_user").post({ distinct_id: USER_ID, category: "$all" })).status).toBe(202);
  });

  it("returns a generic 500 when saving fails", async () => {
    const response = await setup(new Error("db down: internal detail")).post({ distinct_id: USER_ID, category: "$all" });
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("internal detail");
  });
});
