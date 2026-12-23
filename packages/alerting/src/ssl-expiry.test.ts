import { describe, expect, test } from "bun:test";
import { createSslExpiryCheck } from "./ssl-expiry";

const DAY = 24 * 60 * 60_000;
const HOUR = 60 * 60_000;
const START = Date.parse("2026-07-05T12:00:00Z");
const at = (ms: number) => new Date(START + ms);

/** Answers per hostname: when the certificate ends, or why it can't be read. */
function setup(answers: Record<string, number | Error>) {
  let reads = 0;
  const check = createSslExpiryCheck({
    hostnames: Object.keys(answers),
    readExpiry: async (hostname) => {
      reads++;
      const answer = answers[hostname];
      if (typeof answer !== "number") throw answer;
      return answer;
    },
  });
  return { check, answers, reads: () => reads };
}

describe("createSslExpiryCheck", () => {
  test("reads each certificate at most once an hour", async () => {
    const ssl = setup({ "a.example": START + 10 * DAY });
    expect(await ssl.check(at(0))).toEqual([{ hostname: "a.example", daysRemaining: 10 }]);
    await ssl.check(at(HOUR - 1));
    expect(ssl.reads()).toBe(1);
    await ssl.check(at(HOUR));
    expect(ssl.reads()).toBe(2);
  });

  test("a failed check keeps the last known certificate, and its days keep counting down", async () => {
    const ssl = setup({ "a.example": START + 2 * DAY, "b.example": START + 90 * DAY });
    await ssl.check(at(0));
    ssl.answers["a.example"] = new Error("connection refused");
    expect(await ssl.check(at(3 * DAY))).toEqual([
      { hostname: "a.example", daysRemaining: -1 },
      { hostname: "b.example", daysRemaining: 87 },
    ]);
  });

  test("a certificate refused for being expired counts as expired without a known date", async () => {
    const ssl = setup({ "a.example": Object.assign(new Error("certificate has expired"), { code: "CERT_HAS_EXPIRED" }) });
    expect(await ssl.check(at(0))).toEqual([{ hostname: "a.example", daysRemaining: 0 }]);
  });

  test("a host that was never read is left out", async () => {
    const ssl = setup({ "a.example": new Error("timed out"), "b.example": START + 90 * DAY });
    expect((await ssl.check(at(0))).map((c) => c.hostname)).toEqual(["b.example"]);
  });
});
