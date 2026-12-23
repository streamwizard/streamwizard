import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";

interface Captured {
  distinctId: string;
  event: string;
  properties: Record<string, unknown>;
}

const captured: Captured[] = [];
let failCapture = false;

// The real client would open a connection per event; this one only records.
mock.module("posthog-node", () => ({
  PostHog: class {
    capture(message: Captured) {
      if (failCapture) throw new Error("capture failed");
      captured.push(message);
    }
    on() {}
    async shutdown() {}
  },
}));

process.env.POSTHOG_KEY = "phc_test";
const {
  configureTracking,
  flushTracking,
  parseSessionId,
  resetOptOutCache,
  sendsEvents,
  syncMarketingConsent,
  trackServer,
  trackSignedOut,
} = await import("./server");

// The ids the test opt-out table holds, and how many times it was asked.
let optedOut = new Set<string>();
let lookups = 0;
const isOptedOut = async (userId: string) => {
  lookups += 1;
  return optedOut.has(userId);
};

const ENV_KEYS = ["APP_ENV", "NODE_ENV", "POSTHOG_OPT_OUT_USER_IDS"] as const;
const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

beforeEach(() => {
  captured.length = 0;
  failCapture = false;
  delete process.env.APP_ENV;
  delete process.env.POSTHOG_OPT_OUT_USER_IDS;
  process.env.NODE_ENV = "staging";
  optedOut = new Set();
  lookups = 0;
  resetOptOutCache();
  configureTracking({ app: "test-app", isOptedOut });
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("trackServer", () => {
  it("sends the event under the account id, without a person profile", async () => {
    trackServer("user-1", "discord_guild_joined", { linked: true });
    await flushTracking();
    expect(captured).toEqual([
      {
        distinctId: "user-1",
        event: "discord_guild_joined",
        properties: { linked: true, app: "test-app", environment: "staging", $process_person_profile: false },
      },
    ]);
  });

  it("forwards the user agent and nothing else from the request", async () => {
    const headers = new Headers({ "user-agent": "Mozilla/5.0 Test", "x-forwarded-for": "203.0.113.7" });
    trackServer("user-1", "discord_guild_joined", { linked: false }, { request: { headers } });
    await flushTracking();
    expect(captured[0]?.properties.$raw_user_agent).toBe("Mozilla/5.0 Test");
    expect(JSON.stringify(captured[0])).not.toContain("203.0.113.7");
  });

  it("does not let a caller switch the person profile back on", async () => {
    const sneaky = { linked: true, $process_person_profile: true, environment: "production" };
    trackServer("user-1", "discord_guild_joined", sneaky);
    await flushTracking();
    expect(captured[0]?.properties.$process_person_profile).toBe(false);
    expect(captured[0]?.properties.environment).toBe("staging");
  });

  it("builds the person profile for a milestone and sets only the email on it", async () => {
    trackServer("user-1", "discord_linked", { role_status: "granted", source: "settings" }, {
      person: { email: "streamer@example.com" },
    });
    await flushTracking();
    expect(captured[0]?.distinctId).toBe("user-1");
    expect(captured[0]?.properties).not.toHaveProperty("$process_person_profile");
    expect(captured[0]?.properties.$set).toEqual({ email: "streamer@example.com" });
    expect(captured[0]?.properties).not.toHaveProperty("$set_once");
  });

  it("builds the profile without touching the email when the caller has none", async () => {
    trackServer("user-1", "clips_synced", { trigger: "stream_end", skipped: false }, { person: {} });
    await flushTracking();
    expect(captured[0]?.properties).not.toHaveProperty("$process_person_profile");
    expect(captured[0]?.properties).not.toHaveProperty("$set");
    expect(captured[0]?.properties).not.toHaveProperty("$unset");
  });

  it("removes the email from the profile when asked to", async () => {
    trackServer("user-1", "account_deleted", { account_age_days: 3 }, { person: { email: null } });
    await flushTracking();
    expect(captured[0]?.properties.$unset).toEqual(["email"]);
    expect(captured[0]?.properties).not.toHaveProperty("$set");
  });

  it("sets and removes the display name next to the email", async () => {
    trackServer("user-1", "login_completed", { destination: "dashboard", is_new_user: false }, {
      person: { email: "streamer@example.com", name: "Streamer" },
    });
    trackServer("user-1", "account_deleted", { account_age_days: 3 }, { person: { email: null, name: null } });
    await flushTracking();
    expect(captured[0]?.properties.$set).toEqual({ email: "streamer@example.com", name: "Streamer" });
    expect(captured[1]?.properties.$unset).toEqual(["email", "name"]);
  });

  it("stores a reached setup step once, with the time it happened", async () => {
    trackServer("user-1", "overlay_went_live", { overlay_id: "scene-1" }, { person: { reached: "overlay_live" } });
    await flushTracking();
    const setOnce = captured[0]?.properties.$set_once as Record<string, string>;
    expect(Object.keys(setOnce)).toEqual(["setup_overlay_live_at"]);
    expect(Number.isNaN(Date.parse(setOnce.setup_overlay_live_at ?? ""))).toBe(false);
    expect(captured[0]?.properties).not.toHaveProperty("$set");
  });

  it("takes the email off the person of an account that objected to analytics too", async () => {
    optedOut.add("user-8");
    trackServer("user-8", "account_deleted", { account_age_days: 3 }, { person: { email: null, name: null } });
    await flushTracking();
    expect(captured.map((event) => event.properties.$unset)).toEqual([["email", "name"]]);
  });

  it("sends no milestone, and so no email, for an account in the opt-out table", async () => {
    optedOut.add("user-9");
    trackServer("user-9", "login_completed", { destination: "dashboard", is_new_user: true }, {
      person: { email: "objector@example.com" },
    });
    await flushTracking();
    expect(captured).toEqual([]);
  });

  it("flags an account the caller marks as internal, and no other", async () => {
    trackServer("user-2", "discord_guild_joined", { linked: true }, { internal: true });
    trackServer("user-3", "discord_guild_joined", { linked: true });
    await flushTracking();
    expect(captured[1]?.properties).not.toHaveProperty("internal_user");
    expect(captured[0]?.properties.internal_user).toBe(true);
  });

  it("marks an event the browser reported", async () => {
    trackServer("user-1", "discord_guild_joined", { linked: true }, { relayed: true });
    trackServer("user-1", "discord_guild_joined", { linked: true });
    await flushTracking();
    expect(captured[0]?.properties.relayed).toBe(true);
    expect(captured[1]?.properties).not.toHaveProperty("relayed");
  });

  it("sends nothing for an account on the env opt-out list", async () => {
    process.env.POSTHOG_OPT_OUT_USER_IDS = "user-1";
    trackServer("user-1", "discord_guild_joined", { linked: true });
    trackServer("user-2", "discord_guild_joined", { linked: true });
    await flushTracking();
    expect(captured.map((event) => event.distinctId)).toEqual(["user-2"]);
  });

  it("sends nothing in development or when the environment is unknown", async () => {
    process.env.NODE_ENV = "development";
    trackServer("user-1", "discord_guild_joined", { linked: true });
    delete process.env.NODE_ENV;
    trackServer("user-1", "discord_guild_joined", { linked: true });
    await flushTracking();
    expect(captured).toHaveLength(0);
  });

  it("reads the environment from APP_ENV first, as the Next apps set it", async () => {
    process.env.NODE_ENV = "production";
    process.env.APP_ENV = "development";
    trackServer("user-1", "discord_guild_joined", { linked: true });
    await flushTracking();
    expect(captured).toHaveLength(0);
  });

  it("reports a failed capture instead of throwing", async () => {
    const errors: unknown[] = [];
    configureTracking({ app: "test-app", onError: (error) => errors.push(error), isOptedOut });
    failCapture = true;
    expect(() => trackServer("user-1", "discord_guild_joined", { linked: true })).not.toThrow();
    await flushTracking();
    expect(errors).toHaveLength(1);
  });

  it("sends nothing for an account in the opt-out table", async () => {
    optedOut.add("user-1");
    trackServer("user-1", "discord_guild_joined", { linked: true });
    trackServer("user-2", "discord_guild_joined", { linked: true });
    await flushTracking();
    expect(captured.map((event) => event.distinctId)).toEqual(["user-2"]);
  });

  it("asks the opt-out table once per account while the answer is cached", async () => {
    trackServer("user-1", "discord_guild_joined", { linked: true });
    await flushTracking();
    trackServer("user-1", "discord_guild_joined", { linked: false });
    await flushTracking();
    expect(captured).toHaveLength(2);
    expect(lookups).toBe(1);
  });

  it("drops the event and reports when the opt-out check fails", async () => {
    const errors: unknown[] = [];
    configureTracking({
      app: "test-app",
      onError: (error) => errors.push(error),
      isOptedOut: async () => {
        throw new Error("db down");
      },
    });
    trackServer("user-1", "discord_guild_joined", { linked: true });
    await flushTracking();
    expect(captured).toHaveLength(0);
    expect(errors).toHaveLength(1);
  });

  it("drops the event and reports when no opt-out check is configured", async () => {
    const errors: unknown[] = [];
    configureTracking({ app: "test-app", onError: (error) => errors.push(error) });
    trackServer("user-1", "discord_guild_joined", { linked: true });
    await flushTracking();
    expect(captured).toHaveLength(0);
    expect(errors).toHaveLength(1);
  });
});

describe("the events about other people's use", () => {
  const send = (internal: boolean) => {
    trackServer("user-1", "login_failed", { reason: "exchange_failed" }, { internal });
    trackServer("user-1", "account_active", { area: "overlays", days_since_last_visit: 3 }, { internal });
    trackServer("user-1", "plan_changed", { plan: "big", previous_plan: null, reason: "granted" }, { internal });
    trackServer("user-1", "action_failed", { area: "clips", error_code: "timeout" }, { internal });
  };

  it("leave our own accounts out", async () => {
    send(true);
    trackServer("user-1", "clip_played", {}, { internal: true });
    await flushTracking();
    expect(captured.map((one) => one.event)).toEqual(["clip_played"]);
  });

  it("hold their own fields and what every event has, for anyone else", async () => {
    send(false);
    await flushTracking();
    const common = { app: "test-app", environment: "staging", $process_person_profile: false };
    expect(captured.map((one) => one.properties)).toEqual([
      { reason: "exchange_failed", ...common },
      { area: "overlays", days_since_last_visit: 3, ...common },
      { plan: "big", previous_plan: null, reason: "granted", ...common },
      { area: "clips", error_code: "timeout", ...common },
    ]);
  });
});

describe("trackSignedOut", () => {
  it("files everything under one id, without a profile or an opt-out to look up", async () => {
    const headers = new Headers({ "user-agent": "Mozilla/5.0 Test", "x-forwarded-for": "203.0.113.7", cookie: "a=b" });
    trackSignedOut("login_failed", { reason: "access_denied" }, { request: { headers } });
    trackSignedOut("login_failed", { reason: "not_started" });
    await flushTracking();
    expect(captured.map((one) => one.distinctId)).toEqual(["signed-out", "signed-out"]);
    expect(captured[0]?.properties).toEqual({
      reason: "access_denied",
      $raw_user_agent: "Mozilla/5.0 Test",
      app: "test-app",
      environment: "staging",
      $process_person_profile: false,
    });
    expect(lookups).toBe(0);
  });

  it("sends nothing from a computer of ours", async () => {
    process.env.NODE_ENV = "development";
    expect(sendsEvents()).toBe(false);
    trackSignedOut("login_failed", { reason: "access_denied" });
    await flushTracking();
    expect(captured).toEqual([]);
  });
});

describe("syncMarketingConsent", () => {
  const answeredAt = "2026-12-16T10:00:00.000Z";

  it("sets the answer and the email on the person for a yes", async () => {
    syncMarketingConsent("user-1", { optedIn: true, answeredAt, source: "dashboard_prompt" }, {
      email: "streamer@example.com",
    });
    await flushTracking();
    expect(captured[0]?.event).toBe("marketing_consent_changed");
    expect(captured[0]?.properties.email_opt_in).toBe(true);
    expect(captured[0]?.properties.$set).toEqual({
      email: "streamer@example.com",
      email_marketing_opt_in: true,
      email_marketing_answered_at: answeredAt,
    });
  });

  it("sets only the answer for a no, never the email", async () => {
    syncMarketingConsent("user-1", { optedIn: false, answeredAt, source: "settings" }, {
      email: "streamer@example.com",
    });
    await flushTracking();
    expect(captured[0]?.properties.$set).toEqual({ email_marketing_opt_in: false, email_marketing_answered_at: answeredAt });
    expect(JSON.stringify(captured[0])).not.toContain("streamer@example.com");
  });

  it("sends a no even for an account that objected to analytics, without caching it as not opted out", async () => {
    optedOut.add("user-9");
    syncMarketingConsent("user-9", { optedIn: false, answeredAt, source: "settings" });
    await flushTracking();
    expect(captured).toHaveLength(1);
    expect(lookups).toBe(0);
    trackServer("user-9", "discord_guild_joined", { linked: true });
    await flushTracking();
    expect(captured).toHaveLength(1);
  });

  it("does not send a yes for an account that objected to analytics", async () => {
    optedOut.add("user-9");
    syncMarketingConsent("user-9", { optedIn: true, answeredAt, source: "settings" }, { email: "objector@example.com" });
    await flushTracking();
    expect(captured).toEqual([]);
  });

  it("sends nothing outside staging and production, a no included", async () => {
    process.env.NODE_ENV = "development";
    syncMarketingConsent("user-1", { optedIn: false, answeredAt, source: "settings" });
    await flushTracking();
    expect(captured).toEqual([]);
  });
});

describe("replay session id", () => {
  const SESSION = "019b2a4c-7f3e-7a10-9c4d-2e5f6a7b8c9d";

  it("puts a valid session id on the event as $session_id", async () => {
    trackServer("user-1", "clip_played", {}, { sessionId: SESSION });
    await flushTracking();
    expect(captured[0]?.properties.$session_id).toBe(SESSION);
  });

  it("leaves it off when none or a malformed one is given", async () => {
    trackServer("user-1", "clip_played", {});
    trackServer("user-1", "clip_played", {}, { sessionId: "not-a-session" });
    await flushTracking();
    expect(captured).toHaveLength(2);
    for (const event of captured) expect("$session_id" in event.properties).toBe(false);
  });

  it("parses only UUID-shaped strings", () => {
    expect(parseSessionId(SESSION)).toBe(SESSION);
    expect(parseSessionId(SESSION.toUpperCase())).toBe(SESSION.toUpperCase());
    expect(parseSessionId("abc")).toBeUndefined();
    expect(parseSessionId(`${SESSION}x`)).toBeUndefined();
    expect(parseSessionId(42)).toBeUndefined();
    expect(parseSessionId(undefined)).toBeUndefined();
  });
});
