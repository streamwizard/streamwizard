import { describe, expect, it } from "bun:test";
import { leavesMarketingEmail, recordEmailUnsubscribe } from "@/modules/email-preferences/unsubscribe";

const EMAIL = "streamer@gmail.com";

// Just enough of the Supabase client for the account lookup by email and
// saveMarketingConsent's upsert chain.
function fakeClient(accounts: string[], saveError?: { code: string; message: string }) {
  const lookups: string[] = [];
  const upserts: Record<string, unknown>[] = [];
  const client = {
    from: (table: string) =>
      table === "users"
        ? {
            select: () => ({
              ilike: async (_column: string, value: string) => {
                lookups.push(value);
                return { data: accounts.map((id) => ({ id })), error: null };
              },
            }),
          }
        : {
            upsert: (row: Record<string, unknown>) => {
              upserts.push(row);
              return {
                select: () => ({
                  single: async () =>
                    saveError
                      ? { data: null, error: saveError }
                      : { data: { email_opt_in: false, answered_at: "2026-12-16T12:00:00.000Z" }, error: null },
                }),
              };
            },
          },
  };
  return { client: client as never, lookups, upserts };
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
  it("saves a no with the unsubscribe source for the account behind the address", async () => {
    const { client, lookups, upserts } = fakeClient(["account-1"]);
    expect(await recordEmailUnsubscribe(client, { email: " Streamer@Gmail.com ", category: "$all" })).toBe("recorded");
    expect(lookups).toEqual(["Streamer@Gmail.com"]);
    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({
      user_id: "account-1",
      email_opt_in: false,
      source: "email_unsubscribe",
      wording_version: "unsubscribe-link",
    });
  });

  it("matches the address exactly, so a _ or % in it is no wildcard", async () => {
    const { client, lookups } = fakeClient(["account-1"]);
    await recordEmailUnsubscribe(client, { email: "first_last%@gmail.com", category: "$all" });
    expect(lookups).toEqual(["first\\_last\\%@gmail.com"]);
  });

  it("records a no for every account that uses the address", async () => {
    const { client, upserts } = fakeClient(["account-1", "account-2"]);
    expect(await recordEmailUnsubscribe(client, { email: EMAIL, category: "product_news" })).toBe("recorded");
    expect(upserts.map((row) => row.user_id)).toEqual(["account-1", "account-2"]);
  });

  it("leaves our table alone when only the setup emails were left", async () => {
    const { client, lookups, upserts } = fakeClient(["account-1"]);
    expect(await recordEmailUnsubscribe(client, { email: EMAIL, category: "setup_emails" })).toBe("ignored");
    expect(lookups).toHaveLength(0);
    expect(upserts).toHaveLength(0);
  });

  it("reports an address with no account instead of failing", async () => {
    const { client, upserts } = fakeClient([]);
    expect(await recordEmailUnsubscribe(client, { email: EMAIL, category: "$all" })).toBe("unknown_user");
    expect(upserts).toHaveLength(0);
  });

  it("rethrows a database error", async () => {
    const { client } = fakeClient(["account-1"], { code: "08006", message: "connection failure" });
    expect(recordEmailUnsubscribe(client, { email: EMAIL, category: "$all" })).rejects.toMatchObject({ code: "08006" });
  });
});
