import { describe, expect, spyOn, test } from "bun:test";
import { registrationEnd } from "./domain-registration";
import { createExpiryCheck } from "./expiry";

spyOn(console, "warn").mockImplementation(() => {});

const DAY = 24 * 60 * 60_000;
const HOUR = 60 * 60_000;
const START = Date.parse("2026-07-05T12:00:00Z");
const at = (ms: number) => new Date(START + ms);

/** Answers per hostname: when the certificate ends, or why it can't be read. */
function setup(answers: Record<string, number | Error>, refreshMs?: number) {
  let reads = 0;
  const check = createExpiryCheck({
    hostnames: Object.keys(answers),
    refreshMs,
    readExpiry: async (hostname) => {
      reads++;
      const answer = answers[hostname];
      if (typeof answer !== "number") throw answer;
      return answer;
    },
  });
  return { check, answers, reads: () => reads };
}

describe("createExpiryCheck", () => {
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

  test("with a refresh of a day, a date is read once a day and a failed read is tried again after an hour", async () => {
    const domain = setup({ "a.example": new Error("too many requests") }, DAY);
    expect(await domain.check(at(0))).toEqual([]);
    await domain.check(at(HOUR - 1));
    expect(domain.reads()).toBe(1);

    domain.answers["a.example"] = START + 90 * DAY;
    expect((await domain.check(at(HOUR))).map((c) => c.hostname)).toEqual(["a.example"]);
    await domain.check(at(DAY));
    expect(domain.reads()).toBe(2);
    await domain.check(at(DAY + HOUR));
    expect(domain.reads()).toBe(3);
  });
});

describe("registrationEnd", () => {
  test("is the expiration date in the registry's answer", () => {
    const events = [
      { eventAction: "registration", eventDate: "2023-09-13T14:02:36.202Z" },
      { eventAction: "expiration", eventDate: "2027-09-13T14:02:36.202Z" },
    ];
    expect(registrationEnd({ events })).toBe(Date.parse("2027-09-13T14:02:36.202Z"));
  });

  test("throws on an answer without one, so it never counts as a date", () => {
    for (const answer of [null, {}, { events: [] }, { events: [{ eventAction: "expiration", eventDate: "soon" }] }]) {
      expect(() => registrationEnd(answer)).toThrow();
    }
  });
});
