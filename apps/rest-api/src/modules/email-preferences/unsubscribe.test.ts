import { describe, expect, it } from "bun:test";
import { leavesMarketingEmail, recordEmailUnsubscribe } from "@/modules/email-preferences/unsubscribe";

const USER_ID = "7f8c1c2e-6d3a-4b1e-9f0a-2c4d5e6f7a8b";

// Just enough of the Supabase client for saveMarketingConsent's upsert chain.
function fakeClient(outcome: { error?: { code: string; message: string } } = {}) {
  const upserts: unknown[] = [];
  const client = {
    from: () => ({
      upsert: (row: unknown) => {
        upserts.push(row);
        return {
          select: () => ({
            single: async () =>
              outcome.error
                ? { data: null, error: outcome.error }
                : { data: { email_opt_in: false, answered_at: "2026-12-16T12:00:00.000Z" }, error: null },
          }),
        };
      },
    }),
  };
  return { client: client as never, upserts };
}

describe("leavesMarketingEmail", () => {
  it("counts leaving all marketing email and the news category, not the setup emails", () => {
    expect(leavesMarketingEmail("$all")).toBe(true);
    expect(leavesMarketingEmail("product_news")).toBe(true);
    expect(leavesMarketingEmail("setup_emails")).toBe(false);
    expect(leavesMarketingEmail("something_else")).toBe(false);
  });
});

describe("recordEmailUnsubscribe", () => {
  it("saves a no with the unsubscribe source", async () => {
    const { client, upserts } = fakeClient();
    expect(await recordEmailUnsubscribe(client, { userId: USER_ID, category: "$all" })).toBe("recorded");
    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({
      user_id: USER_ID,
      email_opt_in: false,
      source: "email_unsubscribe",
      wording_version: "unsubscribe-link",
    });
  });

  it("leaves our table alone when only the setup emails were left", async () => {
    const { client, upserts } = fakeClient();
    expect(await recordEmailUnsubscribe(client, { userId: USER_ID, category: "setup_emails" })).toBe("ignored");
    expect(upserts).toHaveLength(0);
  });

  it("reports an account that no longer exists instead of failing", async () => {
    const { client } = fakeClient({ error: { code: "23503", message: "fk" } });
    expect(await recordEmailUnsubscribe(client, { userId: USER_ID, category: "$all" })).toBe("unknown_user");
  });

  it("rethrows any other database error", async () => {
    const { client } = fakeClient({ error: { code: "08006", message: "connection failure" } });
    expect(recordEmailUnsubscribe(client, { userId: USER_ID, category: "$all" })).rejects.toMatchObject({ code: "08006" });
  });
});
