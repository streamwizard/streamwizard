import { afterEach, describe, expect, it } from "bun:test";
import type { ErrorEvent, Event, Log, TransactionEvent } from "@sentry/core";
import {
  createErrorLimiter,
  errorLimitKey,
  getSentryOptions,
  redactPreviewPath,
  scrubLog,
  sentryEnvironment,
} from "./index";

describe("scrubLog", () => {
  const STALE_ACTION_LINES = [
    'Failed to find Server Action "78747441349c". This request might be from an older or newer deployment.',
    "The Server Reference ID did not match the expected format.",
  ];

  it("drops stale server action noise from overlays left open across a deploy", () => {
    for (const message of STALE_ACTION_LINES) {
      expect(scrubLog({ level: "error", message }, "web-overlay")).toBeNull();
    }
  });

  it("keeps stale server action errors from every other app", () => {
    for (const service of ["web-admin", "web-streamwizard", "rest-api"]) {
      for (const message of STALE_ACTION_LINES) {
        expect(scrubLog({ level: "error", message }, service)?.message).toBe(message);
      }
    }
  });

  it("getSentryOptions filters by the service it was given", () => {
    const before = process.env.APP_ENV;
    process.env.APP_ENV = "development";
    try {
      const send = (service: string) =>
        getSentryOptions({ dsn: "https://x@example.com/1", service }).beforeSendLog({
          level: "error",
          message: STALE_ACTION_LINES[0]!,
        });
      expect(send("web-overlay")).toBeNull();
      expect(send("web-admin")).not.toBeNull();
    } finally {
      if (before === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = before;
    }
  });

  it("redacts tokens in the message and in string attributes", () => {
    const log: Log = {
      level: "warn",
      message: "refresh failed access_token=abc123",
      attributes: {
        "sentry.message.parameter.0": "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig",
        "sentry.origin": "auto.console.logging",
        count: 3,
      },
    };
    const scrubbed = scrubLog(log, "web-admin");
    expect(scrubbed?.message).toBe("refresh failed [REDACTED]");
    expect(scrubbed?.attributes?.["sentry.message.parameter.0"]).toBe("[REDACTED]");
    expect(scrubbed?.attributes?.["sentry.origin"]).toBe("auto.console.logging");
    expect(scrubbed?.attributes?.count).toBe(3);
  });

  it("drops the filter values of a Supabase request URL", () => {
    const url = "https://db.example.com/rest/v1/users?email=eq.someone@example.com";
    const scrubbed = scrubLog({ level: "error", message: `GET ${url} failed`, attributes: { url } }, "web-admin");
    expect(scrubbed?.message).toBe("GET https://db.example.com/rest/v1/users?[filters] failed");
    expect(scrubbed?.attributes?.url).toBe("https://db.example.com/rest/v1/users?[filters]");
  });
});

describe("scrubLog OAuth client fields", () => {
  const scrub = (message: string) => scrubLog({ level: "error", message }, "web-admin")?.message;

  it("redacts client_secret in query strings, inspected objects and JSON", () => {
    expect(scrub("POST /oauth2/token?client_secret=abc123&grant_type=refresh_token")).toBe(
      "POST /oauth2/token?[REDACTED]&grant_type=refresh_token",
    );
    expect(scrub("params: { client_secret: 'abc123', grant_type: 'client_credentials' }")).toBe(
      "params: { [REDACTED]', grant_type: 'client_credentials' }",
    );
    expect(scrub('{"client_secret":"abc123","grant_type":"client_credentials"}')).toBe(
      '{"[REDACTED]","grant_type":"client_credentials"}',
    );
    expect(scrub("CLIENT_SECRET=abc123")).toBe("[REDACTED]");
  });

  it("redacts client_id in a URL and JSON-serialized tokens", () => {
    expect(scrub("https://id.twitch.tv/oauth2/token?client_id=abc123&grant_type=x")).toBe(
      "https://id.twitch.tv/oauth2/token?[REDACTED]&grant_type=x",
    );
    expect(scrub('{"refresh_token":"abc123","access_token":"def456","scope":[]}')).toBe(
      '{[REDACTED],[REDACTED],"scope":[]}',
    );
  });

  it("leaves lines without those fields alone", () => {
    expect(scrub("[twitch-api] token refresh failed: POST /oauth2/token -> 400")).toBe(
      "[twitch-api] token refresh failed: POST /oauth2/token -> 400",
    );
  });
});

describe("sentryEnvironment", () => {
  const saved = { APP_ENV: process.env.APP_ENV, NODE_ENV: process.env.NODE_ENV };
  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("uses NODE_ENV from Doppler", () => {
    delete process.env.APP_ENV;
    process.env.NODE_ENV = "staging";
    expect(sentryEnvironment()).toBe("staging");
  });

  it("prefers the APP_ENV a Next.js build captured over the runtime NODE_ENV", () => {
    // Next's standalone server forces NODE_ENV=production on a staging box.
    process.env.APP_ENV = "staging";
    process.env.NODE_ENV = "production";
    expect(sentryEnvironment()).toBe("staging");
  });

  it("refuses to run with a missing or unknown environment", () => {
    process.env.APP_ENV = "";
    delete process.env.NODE_ENV;
    expect(() => sentryEnvironment()).toThrow("got nothing");
    process.env.NODE_ENV = "prod";
    expect(() => sentryEnvironment()).toThrow('got "prod"');
  });
});

function errorEvent(type: string, value: string): Event {
  return { exception: { values: [{ type, value }] } };
}

describe("createErrorLimiter", () => {
  const DAY = 24 * 60 * 60_000;

  function limiter(perKey: number, total: number) {
    let t = 0;
    const allow = createErrorLimiter({ perKey, total, windowMs: DAY, now: () => t });
    return { allow, advance: (ms: number) => (t += ms) };
  }

  it("lets the same error through perKey times a window, then drops it until the window resets", () => {
    const { allow, advance } = limiter(3, 100);
    const collision = errorEvent("HttpError", "last: schema collision: cannot group float and integer types together");
    expect([1, 2, 3, 4, 5].map(() => allow(collision))).toEqual([true, true, true, false, false]);
    advance(DAY);
    expect(allow(collision)).toBe(true);
  });

  it("treats errors that only differ by ids and numbers as the same error", () => {
    const { allow } = limiter(1, 100);
    expect(allow(errorEvent("Error", "clip 123 failed for 5f1c2a3b-0000-4000-8000-123456789abc"))).toBe(true);
    expect(allow(errorEvent("Error", "clip 456 failed for 9e8d7c6b-1111-4111-8111-abcdefabcdef"))).toBe(false);
    expect(allow(errorEvent("TypeError", "clip 456 failed"))).toBe(true);
  });

  it("caps all errors together, so many different errors can't flood either", () => {
    const { allow } = limiter(10, 5);
    const results = Array.from({ length: 7 }, (_, i) =>
      allow(errorEvent("Error", `distinct failure ${"x".repeat(i)}`)),
    );
    expect(results).toEqual([true, true, true, true, true, false, false]);
  });

  it("lets a new error through after 500 of another one", () => {
    const { allow } = limiter(20, 200);
    const stuck = Array.from({ length: 500 }, (_, n) => allow(errorEvent("Error", `request ${n} timed out`)));
    expect(stuck.filter(Boolean)).toHaveLength(20);
    expect(allow(errorEvent("TypeError", "undefined is not a function"))).toBe(true);
  });

  it("keys message-only events on the message", () => {
    expect(errorLimitKey({ message: "Supabase returned 503 for query 42" })).toBe(
      "Supabase returned <n> for query <n>",
    );
  });
});

describe("redactPreviewPath", () => {
  it("masks the token of a CMS preview link", () => {
    expect(redactPreviewPath("https://streamwizard.org/preview/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ?x=1")).toBe(
      "https://streamwizard.org/preview/[token]?x=1",
    );
    expect(redactPreviewPath("GET /preview/[token]")).toBe("GET /preview/[token]");
    expect(redactPreviewPath("/pricing")).toBe("/pricing");
  });

  const TOKEN = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";

  function options() {
    const before = process.env.APP_ENV;
    process.env.APP_ENV = "development";
    try {
      return getSentryOptions({ dsn: "https://x@example.com/1", service: "test" });
    } finally {
      if (before === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = before;
    }
  }

  it("masks the token anywhere in an error event", () => {
    const event = {
      request: { url: `https://streamwizard.org/preview/${TOKEN}` },
      breadcrumbs: [{ category: "navigation", data: { from: `/preview/${TOKEN}`, to: "/pricing" } }],
      contexts: { trace: { data: { "url.full": `https://streamwizard.org/preview/${TOKEN}` } } },
    } as unknown as ErrorEvent;
    const out = options().beforeSend(event);
    expect(JSON.stringify(out)).not.toContain(TOKEN);
  });

  it("does not throw on frozen or getter-only properties", () => {
    const frozen = Object.freeze({ url: "/pricing" });
    const getterOnly = {};
    Object.defineProperty(getterOnly, "url", { get: () => "/pricing", enumerable: true });
    const event = {
      request: { url: `https://streamwizard.org/preview/${TOKEN}` },
      contexts: { frozen, getterOnly },
    } as unknown as ErrorEvent;
    const out = options().beforeSend(event);
    expect(JSON.stringify(out)).not.toContain(TOKEN);
  });

  it("masks the token in transactions and their spans", () => {
    const event = {
      type: "transaction",
      transaction: `GET /preview/${TOKEN}`,
      spans: [{ data: { "http.target": `/preview/${TOKEN}` } }],
    } as unknown as TransactionEvent;
    const out = options().beforeSendTransaction(event);
    expect(JSON.stringify(out)).not.toContain(TOKEN);
    expect(out?.transaction).toBe("GET /preview/[token]");
  });

  it("masks the token in logs", () => {
    const out = scrubLog({ level: "info", message: `rendered /preview/${TOKEN}`, attributes: { url: `/preview/${TOKEN}` } }, "web-streamwizard");
    expect(JSON.stringify(out)).not.toContain(TOKEN);
  });

  // Built from parts: no whole key in the repo, also not a made-up one.
  const KEY_ID = "swcms_0123456789ab";
  const SECRET = `${"Ab-_9".repeat(8)}xyz`;
  const KEY = `${KEY_ID}_${SECRET}`;

  it("masks a CMS agent's key wherever it is, and leaves the part that says which one", () => {
    const event = {
      message: `refused ${KEY}`,
      request: { headers: { authorization: KEY }, data: { note: KEY } },
      breadcrumbs: [{ message: `sent ${KEY}, twice ${KEY}` }],
    } as unknown as ErrorEvent;
    const text = JSON.stringify(options().beforeSend(event));
    expect(text).not.toContain(SECRET);
    expect(text).toContain(`${KEY_ID}_[key]`);
  });

  it("masks a CMS agent's key in logs", () => {
    const out = scrubLog({ level: "info", message: `made ${KEY}`, attributes: { key: KEY } }, "web-admin");
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });
});

describe("getSentryOptions", () => {
  function options(env: string, service: string) {
    const before = process.env.APP_ENV;
    process.env.APP_ENV = env;
    try {
      return getSentryOptions({ dsn: "https://x@example.com/1", service });
    } finally {
      if (before === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = before;
    }
  }

  const request = () => ({
    method: "GET",
    url: "https://ws.example.com/ws?token=QUERY",
    query_string: "token=QUERY",
    cookies: { session: "COOKIE" },
    data: "BODY",
    headers: { authorization: "Bearer HEADER", cookie: "session=COOKIE", "x-node-key": "NODEKEY", "user-agent": "Browser/1" },
  });

  it("sends the route and the browser of a request, and nothing else of it", () => {
    const { beforeSend, beforeSendTransaction } = options("development", "ws-server");
    const wanted = { method: "GET", url: "https://ws.example.com/ws", headers: { "User-Agent": "Browser/1" } };
    expect(beforeSend({ message: "boom", request: request() } as unknown as ErrorEvent)?.request).toEqual(wanted);
    expect(beforeSendTransaction({ type: "transaction", request: request() } as TransactionEvent)?.request).toEqual(wanted);
  });

  it("drops an event it can't clean instead of throwing", () => {
    const { beforeSend, beforeSendTransaction, beforeSendLog } = options("development", "ws-server");
    const broken = () => Object.defineProperty({}, "url", { get: () => { throw new Error("no access"); }, enumerable: true });
    expect(beforeSend({ message: "broken event", contexts: { broken: broken() } } as unknown as ErrorEvent)).toBeNull();
    expect(beforeSendTransaction({ type: "transaction", contexts: { broken: broken() } } as unknown as TransactionEvent)).toBeNull();
    expect(beforeSendLog({ level: "error", message: { toString: broken } } as unknown as Log)).toBeNull();
  });

  it("masks OAuth and socket tokens in the breadcrumbs of an error", () => {
    const { beforeSend } = options("development", "rest-api");
    const query = "?client_id=CLIENTID&client_secret=SECRET&grant_type=refresh_token&refresh_token=REFRESH";
    const event = {
      message: "boom",
      breadcrumbs: [
        { category: "http", data: { url: "https://id.twitch.tv/oauth2/token", "http.query": query } },
        { category: "http", data: { url: "wss://ws.example.com/ws?token=SOCKET&role=subscriber" } },
      ],
    } as unknown as ErrorEvent;
    const out = beforeSend(event);
    expect(JSON.stringify(out)).not.toMatch(/CLIENTID|SECRET|REFRESH|SOCKET/);
    expect(out?.breadcrumbs?.[1]?.data?.url).toBe("wss://ws.example.com/ws?token=[REDACTED]&role=subscriber");
  });

  it("leaves the live SDK objects on an event alone", () => {
    const { beforeSend } = options("development", "rest-api");
    const live = Object.defineProperty({}, "buffer", { get: () => { throw new Error("touched"); }, enumerable: true });
    const event = { message: "boom", sdkProcessingMetadata: { client: live } } as unknown as ErrorEvent;
    expect(beforeSend(event)?.message).toBe("boom");
  });

  it("sends one in twenty traces from the dashboard and its API in production", () => {
    expect(options("production", "rest-api").tracesSampleRate).toBe(0.05);
    expect(options("production", "web-streamwizard").tracesSampleRate).toBe(0.05);
  });

  it("sends no traces from the other apps in production", () => {
    for (const service of ["web-overlay", "web-admin", "ws-server", "discord-bot"]) {
      expect(options("production", service).tracesSampleRate).toBeUndefined();
    }
  });

  it("sends one in five traces from staging", () => {
    expect(options("staging", "rest-api").tracesSampleRate).toBe(0.2);
    expect(options("development", "rest-api").tracesSampleRate).toBe(1);
  });
});
