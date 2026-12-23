import { beforeAll, describe, expect, it } from "bun:test";
import * as Sentry from "@sentry/core";
import { createClient } from "@supabase/supabase-js";
import { getSentryOptions } from "./index";
import { createSupabaseIntegration } from "./supabase";

// Runs real queries, on a fake fetch, through a real Sentry client whose
// transport keeps what would be sent.
const sent: string[] = [];
const VALUES = ["overlay-token-value", "someone@example.com", "Some Name", "1234567"];

const answers: Record<string, () => Response> = {
  users: () => Response.json({ message: "permission denied", code: "42501" }, { status: 403 }),
};
const fakeFetch = async (input: string | URL | Request) => {
  const table = new URL(String(input)).pathname.split("/").at(-1) ?? "";
  return answers[table]?.() ?? Response.json([]);
};
const db = createClient("https://db.example.com", "key", { global: { fetch: fakeFetch as typeof fetch } });

beforeAll(async () => {
  process.env.APP_ENV = "development";
  const client = new Sentry.ServerRuntimeClient({
    ...getSentryOptions({ dsn: "https://key@sentry.example.com/1", service: "test" }),
    integrations: [createSupabaseIntegration(Sentry)],
    stackParser: () => [],
    transport: (options) =>
      Sentry.createTransport(options, async (request) => {
        sent.push(typeof request.body === "string" ? request.body : new TextDecoder().decode(request.body));
        return { statusCode: 200 };
      }),
  });
  Sentry.setCurrentClient(client);
  client.init();

  await Sentry.startSpan({ name: "request" }, async () => {
    await db.from("overlay_scenes").select("id, name").eq("subscriber_token", VALUES[0]).or(`email.eq.${VALUES[1]}`);
    await db.from("integrations_twitch").update({ email: VALUES[1], twitch_username: VALUES[2] }).eq("twitch_user_id", VALUES[3]);
    await db.from("users").insert({ email: VALUES[1], name: VALUES[2] });
  });
  await client.flush(1000);
});

describe("Supabase queries in Sentry", () => {
  it("sends the error and the trace without any filter or column value", () => {
    const all = sent.join("\n");
    expect(all).toContain("permission denied");
    expect(all).toContain('"type":"transaction"');
    for (const value of VALUES) expect(all).not.toContain(value);
  });

  it("keeps the table, the filters' operators and columns, and the written column names", () => {
    const all = sent.join("\n");
    expect(all).toContain("from(overlay_scenes)");
    expect(all).toContain("eq(subscriber_token)");
    expect(all).toContain("twitch_username");
  });
});

describe("Supabase request URLs in Sentry", () => {
  const url = `https://db.example.com/rest/v1/overlay_scenes?subscriber_token=eq.${VALUES[0]}`;
  const options = () => getSentryOptions({ dsn: "", service: "test" });

  it("drops the filters from breadcrumbs and spans about a query", () => {
    const event = {
      breadcrumbs: [
        { category: "fetch", data: { url } },
        { category: "http", data: { url: url.split("?")[0], "http.query": `?subscriber_token=eq.${VALUES[0]}` } },
      ],
      spans: [{ description: `GET ${url}`, data: { "url.full": url, "url.query": `subscriber_token=eq.${VALUES[0]}` } }],
    };
    const transaction = options().beforeSendTransaction(structuredClone(event) as unknown as Sentry.TransactionEvent);
    const error = options().beforeSend(structuredClone(event) as unknown as Sentry.ErrorEvent);
    for (const out of [transaction, error]) {
      expect(JSON.stringify(out)).not.toContain(VALUES[0]);
      expect(JSON.stringify(out)).toContain("/rest/v1/overlay_scenes?[filters]");
    }
  });

  it("leaves the query of other requests alone", () => {
    const event = { spans: [{ data: { "url.full": "https://streamwizard.org/clips", "url.query": "page=2" } }] };
    const out = options().beforeSendTransaction(structuredClone(event) as unknown as Sentry.TransactionEvent);
    expect(JSON.stringify(out)).toContain("page=2");
  });
});
