import { afterAll, afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { getRuleCatalog } from "../rules";
import type { EnvContext } from "../types";
import { countRefused, sentryRules, statsUrl } from "./sentry";

const group = (outcome: string, reason: string | null, quantity: number) => ({
  by: { outcome, reason },
  totals: { "sum(quantity)": quantity },
  series: { "sum(quantity)": [quantity] },
});
const FULL = [group("accepted", null, 170), group("rate_limited", "error_usage_exceeded", 300), group("client_discard", "ratelimit_backoff", 40)];

const VARIABLES = ["SENTRY_DSN", "SENTRY_DSN_ALERT_WORKER", "SENTRY_STATS_TOKEN"] as const;
const before = VARIABLES.map((name) => [name, process.env[name]] as const);
let answer: () => Response;
const request = spyOn(globalThis, "fetch").mockImplementation((async () => answer()) as unknown as typeof fetch);
const log = spyOn(console, "log").mockImplementation(() => {});

const evaluate = (warn?: number) => sentryRules(warn === undefined ? {} : { "sentry.errors_refused": { warn } })[0]!.evaluate({} as EnvContext);

let day = 0;
beforeEach(() => {
  // Another day, so no test gets the answer the one before it kept.
  setSystemTime(new Date(Date.UTC(2026, 11, (day += 1))));
  answer = () => Response.json({ start: "", end: "", intervals: [], groups: FULL });
  request.mockClear();
  log.mockClear();
  delete process.env.SENTRY_DSN;
  process.env.SENTRY_DSN_ALERT_WORKER = "https://key@o42.ingest.de.sentry.io/7";
  process.env.SENTRY_STATS_TOKEN = "test-token";
});
afterEach(() => {
  setSystemTime();
});
afterAll(() => {
  request.mockRestore();
  log.mockRestore();
  for (const [name, value] of before) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe("sentry.errors_refused", () => {
  // First: the line is written once per process.
  test("without a token it stays quiet and says once that it isn't configured", async () => {
    delete process.env.SENTRY_STATS_TOKEN;
    expect(await evaluate()).toEqual([]);
    expect(await evaluate()).toEqual([]);
    expect(request).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toContain("not configured");
  });

  test("a day with many refused errors gives an alert", async () => {
    const [breach, ...rest] = await evaluate();
    expect(rest).toEqual([]);
    expect(breach).toMatchObject({ entityId: "", severity: "warn", value: 340 });
    expect(breach?.message).toContain("340 errors");

    const [url, init] = request.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).origin + new URL(url).pathname).toBe("https://de.sentry.io/api/0/organizations/42/stats_v2/");
    expect(Object.fromEntries(new URL(url).searchParams)).toMatchObject({ statsPeriod: "24h", category: "error" });
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer test-token");
  });

  test("a few refused errors don't", async () => {
    answer = () => Response.json({ groups: [group("rate_limited", "key_quota", 10)] });
    expect(await evaluate()).toEqual([]);
    expect(await evaluate(9)).toHaveLength(1);
  });

  test("asks Sentry once an hour, however often the rules run", async () => {
    for (let n = 0; n < 20; n++) await evaluate();
    expect(request).toHaveBeenCalledTimes(1);
    setSystemTime(new Date(Date.now() + 61 * 60_000));
    await evaluate();
    expect(request).toHaveBeenCalledTimes(2);
  });

  test("an answer it can't use is an error, so an open alert stays open", async () => {
    answer = () => new Response("no", { status: 403 });
    await expect(evaluate()).rejects.toThrow("403");
    answer = () => Response.json({ detail: "something else" });
    await expect(evaluate()).rejects.toThrow();
  });

  test("ships in the catalog for prod only: the environments share one organization", () => {
    expect(getRuleCatalog().find((rule) => rule.id === "sentry.errors_refused")).toMatchObject({
      group: "Sentry",
      defaultEnabled: true,
      defaultEnvs: ["prod"],
      warn: { default: 10 },
    });
  });
});

test("what our own code chose not to send isn't refused", () => {
  const own = [group("client_discard", "before_send", 900), group("filtered", "browser-extensions", 50), group("invalid", "duplicate", 3)];
  expect(countRefused({ groups: own })).toBe(0);
});

test("the organization and its region come from the DSN", () => {
  expect(statsUrl("https://key@o1.ingest.sentry.io/2")).toStartWith("https://sentry.io/api/0/organizations/1/");
  expect(statsUrl("https://key@o1.ingest.us.sentry.io/2")).toStartWith("https://us.sentry.io/api/0/organizations/1/");
  expect(statsUrl("https://key@sentry.example/2")).toBeUndefined();
  expect(statsUrl("https://key@o1.ingest.sentry.io.example.com/2")).toBeUndefined();
  expect(statsUrl("not a url")).toBeUndefined();
});
