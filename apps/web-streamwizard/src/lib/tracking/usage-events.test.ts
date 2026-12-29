import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { gunzipSync } from "node:zlib";
import { flushTracking, resetOptOutCache } from "@repo/posthog/server";
import { TwitchApi } from "@repo/twitch-api";
import { NextRequest } from "next/server";

// login_failed, account_active and action_failed the way they reach PostHog:
// the real client sends to a server on this computer, and every test looks at
// all that arrived there.

interface Arrived {
  event: string;
  distinct_id: string;
  properties: Record<string, unknown>;
}
let arrived: Arrived[] = [];
const posthog = Bun.serve({
  port: 0,
  async fetch(request) {
    const raw = Buffer.from(await request.arrayBuffer());
    const text = request.headers.get("content-encoding") === "gzip" ? gunzipSync(raw).toString() : raw.toString();
    arrived.push(...((JSON.parse(text) as { batch?: Arrived[] }).batch ?? []));
    return Response.json({ status: 1 });
  },
});

const ENV = { APP_ENV: "staging", POSTHOG_KEY: "phc_test", POSTHOG_HOST: posthog.url.origin };
const envBefore = Object.keys(ENV).map((key) => [key, process.env[key]] as const);
Object.assign(process.env, ENV);

const ACCOUNT = { sub: "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f", email: "streamer@example.com", user_metadata: { full_name: "SecretName" } };
let claims: typeof ACCOUNT | null = ACCOUNT;
const REFUSED = { data: null, error: { status: 400, code: "bad_code" } };
let exchange: { data: unknown; error: unknown };
/** What the database answers: days since the last visit, or already counted. */
let visits: ({ days_since_last_visit: number | null }[] | Error)[] = [];
let visitCalls = 0;

const realServer = { ...(await import("@repo/supabase/next/server")) };
const realAdmin = { ...(await import("@repo/supabase/next/admin")) };
const realHeaders = { ...(await import("next/headers")) };
mock.module("@repo/supabase/next/server", () => ({
  ...realServer,
  createClient: async () => ({
    auth: { getClaims: async () => ({ data: { claims } }), exchangeCodeForSession: async () => exchange },
  }),
}));
mock.module("@repo/supabase/next/admin", () => ({
  ...realAdmin,
  supabaseAdmin: {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
    rpc: () => ({
      overrideTypes: async () => {
        visitCalls++;
        const answer = visits.shift() ?? [];
        return answer instanceof Error ? { data: null, error: answer } : { data: answer, error: null };
      },
    }),
  },
}));
mock.module("next/headers", () => ({
  ...realHeaders,
  headers: async () => new Headers({ "user-agent": "Mozilla/5.0 Test", "x-forwarded-for": "203.0.113.7" }),
}));
const reported = spyOn(await import("@repo/sentry"), "reportError").mockReturnValue(undefined);

const { ActionError, toActionError } = await import("@/lib/action-error");
const { unlinkDiscord } = await import("@/actions/auth/link-discord");
const { lookupTwitchViewer } = await import("@/actions/twitch/search");
const { createStreamMarker } = await import("@/actions/twitch/vods");
const { GET: twitchCallback } = await import("@/app/(auth)/auth/callback/twitch/route");
const { POST: activity } = await import("@/app/api/activity/route");

afterAll(async () => {
  await posthog.stop(true);
  for (const [key, value] of envBefore) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  reported.mockRestore();
  mock.module("@repo/supabase/next/server", () => realServer);
  mock.module("@repo/supabase/next/admin", () => realAdmin);
  mock.module("next/headers", () => realHeaders);
});

beforeEach(() => {
  arrived = [];
  visits = [];
  visitCalls = 0;
  claims = ACCOUNT;
  exchange = REFUSED;
  resetOptOutCache();
});
afterEach(() => reported.mockClear());

/** The events that arrived, with only the properties that say something. */
async function received(): Promise<Record<string, unknown>[]> {
  // An action doesn't wait for its event, so give it a turn to get to the client.
  for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
  await flushTracking();
  const COMMON = ["app", "environment", "$process_person_profile", "$raw_user_agent", "relayed"];
  return arrived.map(({ event, distinct_id, properties }) => ({
    event,
    by: distinct_id,
    ...Object.fromEntries(Object.entries(properties).filter(([key]) => !COMMON.includes(key) && !/^\$(lib|geoip|is_server|uuid)/.test(key))),
  }));
}

describe("action_failed", () => {
  it("says which part and what kind of error, and never the message", async () => {
    toActionError(
      { code: "23505", message: 'duplicate key: "SecretTitle"', details: "Key (name)=(SecretTitle)", hint: null },
      "actions/overlays",
      "Couldn't save SecretTitle.",
      { overlayId: "secret-id" },
    );
    toActionError(new ActionError("You already have SecretTitle."), "workflows.save", "Couldn't save.");
    expect(await received()).toEqual([
      { event: "action_failed", by: ACCOUNT.sub, area: "overlays", error_code: "conflict" },
      { event: "action_failed", by: ACCOUNT.sub, area: "workflows", error_code: "refused" },
    ]);
    expect(JSON.stringify(arrived)).not.toMatch(/secret|streamer@|203\.0\.113/i);
  });

  it("counts an error nobody gets a report of, and one that ends on the error page", async () => {
    const auth = { getUserIdentities: async () => ({ data: null, error: { status: 500, message: "SecretName" } }) };
    const authModule = await import("@/lib/auth");
    const checks = [spyOn(authModule, "tryAuthContext"), spyOn(authModule, "getAuthContextOrRedirect")];
    for (const check of checks) check.mockResolvedValue({ supabase: { auth }, user: { id: ACCOUNT.sub }, broadcasterId: "1" } as never);
    const notLive = Object.assign(new Error("SecretName"), { isAxiosError: true, response: { status: 404 } });
    const twitch = new TwitchApi(null);
    const marker = spyOn(Object.getPrototypeOf(twitch.markers), "createMarker").mockRejectedValue(notLive);
    const lookup = spyOn(Object.getPrototypeOf(twitch.search), "lookupUserByLogin").mockRejectedValue({ code: "ECONNRESET" });

    expect((await createStreamMarker()).success).toBe(false);
    expect((await lookupTwitchViewer("someone")).error).toContain("Couldn't reach Twitch");
    await expect(unlinkDiscord()).rejects.toThrow("NEXT_REDIRECT");
    for (const spy of [...checks, marker, lookup]) spy.mockRestore();

    const sent = await received();
    expect(sent).toHaveLength(3);
    expect(sent).toEqual(expect.arrayContaining([
      { event: "action_failed", by: ACCOUNT.sub, area: "vods", error_code: "not_found" },
      { event: "action_failed", by: ACCOUNT.sub, area: "twitch", error_code: "network" },
      { event: "action_failed", by: ACCOUNT.sub, area: "account", error_code: "service" },
    ]));
  });

  it("leaves our own accounts out, and anyone who isn't signed in", async () => {
    claims = { ...ACCOUNT, email: "someone@amrio.nl" };
    toActionError(new Error("boom"), "workflows.save", "Couldn't save.");
    expect(await received()).toEqual([]);
    claims = null;
    toActionError(new Error("boom"), "reader-comments.place", "Couldn't save.");
    expect(await received()).toEqual([]);
  });
});

describe("login_failed", () => {
  const callback = (query: string) => twitchCallback(new Request(`https://streamwizard.test/auth/callback/twitch?${query}`));

  it("counts a failed sign-in once, under nobody", async () => {
    await callback("code=used-before");
    await callback("error=access_denied&error_description=SecretText");
    await callback("error=server_error&error_description=SecretText");
    const event = "login_failed";
    expect(await received()).toEqual([
      { event, by: "signed-out", reason: "exchange_failed" },
      { event, by: "signed-out", reason: "access_denied" },
      { event, by: "signed-out", reason: "provider_error" },
    ]);
    expect(JSON.stringify(arrived)).not.toMatch(/secret|203\.0\.113/i);
  });

  it("files it under the account once we know whose sign-in it was", async () => {
    const user = { id: ACCOUNT.sub, email: ACCOUNT.email };
    exchange = { data: { session: { user, provider_token: null, provider_refresh_token: null }, user }, error: null };
    await callback("code=fine");
    exchange = { data: { session: { user: { ...user, email: "someone@amrio.nl" } } }, error: null };
    await callback("code=fine");
    expect(await received()).toEqual([{ event: "login_failed", by: ACCOUNT.sub, reason: "missing_tokens" }]);
  });

  it("doesn't count a crawler without a code, or someone who grants no extra rights", async () => {
    await callback("");
    await callback("error=access_denied&scope_upgrade=cloud_obs&next=/dashboard");
    await callback("error=server_error&scope_upgrade=cloud_obs&next=/dashboard");
    expect(await received()).toEqual([]);
  });
});

describe("account_active", () => {
  const report = (body: unknown) =>
    activity(
      new NextRequest("https://streamwizard.test/api/activity", {
        method: "POST",
        headers: { "sec-fetch-site": "same-origin" },
        body: JSON.stringify(body),
      }),
    );
  const visit = (area: string) => report({ event: "account_active", properties: { area, days_since_last_visit: 999, name: "SecretName" } });

  it("arrives once a day, with the days our own table gives", async () => {
    // The first tab gets the row. The second, and one on another server, get none.
    visits = [[{ days_since_last_visit: 3 }], [], []];
    const answers = await Promise.all([visit("overlays"), visit("clips"), visit("deck")]);
    expect(answers.map((answer) => answer.status)).toEqual([204, 204, 204]);
    expect(await received()).toEqual([{ event: "account_active", by: ACCOUNT.sub, area: "overlays", days_since_last_visit: 3 }]);
    expect(JSON.stringify(arrived)).not.toMatch(/secret|streamer@/i);
  });

  it("knows the first visit ever from one after a while", async () => {
    visits = [[{ days_since_last_visit: null }]];
    await visit("home");
    expect(await received()).toEqual([{ event: "account_active", by: ACCOUNT.sub, area: "home", days_since_last_visit: null }]);
  });

  it("doesn't count our own accounts, not even in the table", async () => {
    claims = { ...ACCOUNT, email: "someone@amrio.nl" };
    visits = [[{ days_since_last_visit: 1 }]];
    await visit("home");
    expect(await received()).toEqual([]);
    expect(visitCalls).toBe(0);
  });

  it("sends nothing when the count fails, and refuses a part that doesn't exist", async () => {
    visits = [new Error("function count_account_visit does not exist")];
    expect((await visit("home")).status).toBe(204);
    expect((await visit("/dashboard/clips/SecretFolder")).status).toBe(400);
    expect(await received()).toEqual([]);
    expect(reported.mock.calls.map(([, tag]) => tag)).toEqual(["activity.count-visit"]);
  });
});
