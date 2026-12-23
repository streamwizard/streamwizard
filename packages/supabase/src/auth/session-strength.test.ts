import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isStrongSession, STRONG_SESSION_MAX_AGE_MS } from "./session-strength";

// A session is strong when it is aal2 and its authenticator code is recent.
// The times in `amr` are seconds; `now` is milliseconds.

const NOW = Date.UTC(2027, 0, 9, 12, 0, 0);
const NOW_SECONDS = NOW / 1000;
const MAX_AGE_SECONDS = STRONG_SESSION_MAX_AGE_MS / 1000;

const totp = (secondsAgo: number) => ({ method: "totp", timestamp: NOW_SECONDS - secondsAgo });
const oauth = (secondsAgo: number) => ({ method: "oauth", timestamp: NOW_SECONDS - secondsAgo });

describe("isStrongSession", () => {
  test("aal2 with a code entered just now is strong", () => {
    expect(isStrongSession({ aal: "aal2", amr: [totp(0), oauth(30)] }, NOW)).toBe(true);
  });

  test("the code counts until the limit, and not at it", () => {
    expect(isStrongSession({ aal: "aal2", amr: [totp(MAX_AGE_SECONDS - 1)] }, NOW)).toBe(true);
    expect(isStrongSession({ aal: "aal2", amr: [totp(MAX_AGE_SECONDS)] }, NOW)).toBe(false);
    expect(isStrongSession({ aal: "aal2", amr: [totp(MAX_AGE_SECONDS + 1)] }, NOW)).toBe(false);
  });

  test("a recent Twitch sign-in does not renew an old code", () => {
    expect(isStrongSession({ aal: "aal2", amr: [oauth(5), totp(MAX_AGE_SECONDS + 60)] }, NOW)).toBe(false);
  });

  test("the newest code counts when there is more than one entry", () => {
    expect(isStrongSession({ aal: "aal2", amr: [totp(MAX_AGE_SECONDS + 60), totp(10)] }, NOW)).toBe(true);
  });

  test("aal1 is never strong, whatever amr says", () => {
    expect(isStrongSession({ aal: "aal1", amr: [totp(0)] }, NOW)).toBe(false);
    expect(isStrongSession({ amr: [totp(0)] } as never, NOW)).toBe(false);
  });

  test("aal2 without a time for the code is not strong", () => {
    expect(isStrongSession({ aal: "aal2" }, NOW)).toBe(false);
    expect(isStrongSession({ aal: "aal2", amr: [] }, NOW)).toBe(false);
    expect(isStrongSession({ aal: "aal2", amr: ["totp"] }, NOW)).toBe(false);
    expect(isStrongSession({ aal: "aal2", amr: [oauth(0)] }, NOW)).toBe(false);
    expect(isStrongSession({ aal: "aal2", amr: [{ method: "totp" }] } as never, NOW)).toBe(false);
    expect(isStrongSession({ aal: "aal2", amr: [{ method: "totp", timestamp: "now" }] } as never, NOW)).toBe(false);
    expect(isStrongSession({ aal: "aal2", amr: [{ method: "totp", timestamp: Number.NaN }] }, NOW)).toBe(false);
    expect(isStrongSession({ aal: "aal2", amr: "totp" } as never, NOW)).toBe(false);
    expect(isStrongSession({ aal: "aal2", amr: [null] } as never, NOW)).toBe(false);
  });

  test("no claims is not strong", () => {
    expect(isStrongSession(null, NOW)).toBe(false);
    expect(isStrongSession(undefined, NOW)).toBe(false);
  });

  test("the clock is the current time unless one is passed in", () => {
    const seconds = Math.floor(Date.now() / 1000);
    expect(isStrongSession({ aal: "aal2", amr: [{ method: "totp", timestamp: seconds }] })).toBe(true);
    expect(isStrongSession({ aal: "aal2", amr: [{ method: "totp", timestamp: seconds - MAX_AGE_SECONDS - 60 }] })).toBe(false);
  });
});

// public.is_strong_admin() applies the same limit to what the database's own
// API hands out. Its newest definition, over all migrations, is the one in use.
// Written another way since? Then change the pattern here too.
describe("the SQL twin", () => {
  const dir = join(import.meta.dir, "../../../../supabase/migrations");
  const definitions = readdirSync(dir)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => readFileSync(join(dir, file), "utf8"))
    .flatMap((sql) => [...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.is_strong_admin\(\)[\s\S]*?\$\$([\s\S]*?)\$\$/g)])
    .map((match) => match[1]!);

  test("is_strong_admin() allows a code the same age", () => {
    const hours = definitions.at(-1)?.match(/interval '(\d+) hours'/)?.[1];
    expect(Number(hours) * 60 * 60_000).toBe(STRONG_SESSION_MAX_AGE_MS);
  });
});
