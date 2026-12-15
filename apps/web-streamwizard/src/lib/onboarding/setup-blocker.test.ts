import { describe, expect, it } from "bun:test";
import { mayAskSetupBlocker, shouldAskSetupBlocker } from "./setup-blocker";

const DAY = 24 * 60 * 60_000;
const NOW = Date.parse("2026-12-16T12:00:00Z");
const daysAgo = (days: number) => new Date(NOW - days * DAY).toISOString();

const stuck = { accountCreatedAt: daysAgo(5), overlayInObs: false, internal: false, now: NOW };

describe("mayAskSetupBlocker", () => {
  it("asks accounts at least 3 days old with no overlay in OBS", () => {
    expect(mayAskSetupBlocker(stuck)).toBe(true);
    expect(mayAskSetupBlocker({ ...stuck, accountCreatedAt: daysAgo(3) })).toBe(true);
  });

  it("leaves new accounts, working setups and our own accounts alone", () => {
    expect(mayAskSetupBlocker({ ...stuck, accountCreatedAt: daysAgo(2.9) })).toBe(false);
    expect(mayAskSetupBlocker({ ...stuck, overlayInObs: true })).toBe(false);
    expect(mayAskSetupBlocker({ ...stuck, internal: true })).toBe(false);
  });

  it("does not ask when the sign-up date can't be read", () => {
    expect(mayAskSetupBlocker({ ...stuck, accountCreatedAt: "" })).toBe(false);
  });
});

describe("shouldAskSetupBlocker", () => {
  const response = (answered_at: string | null, dismiss_count: number, last_dismissed_at: string | null) => ({
    answered_at,
    dismiss_count,
    last_dismissed_at,
  });

  it("asks an eligible account that never saw the card", () => {
    expect(shouldAskSetupBlocker({ ...stuck, response: null })).toBe(true);
  });

  it("never asks again once answered", () => {
    expect(shouldAskSetupBlocker({ ...stuck, response: response(daysAgo(1), 0, null) })).toBe(false);
  });

  it("comes back once, 14 days after the first 'not now'", () => {
    expect(shouldAskSetupBlocker({ ...stuck, response: response(null, 1, daysAgo(13)) })).toBe(false);
    expect(shouldAskSetupBlocker({ ...stuck, response: response(null, 1, daysAgo(14)) })).toBe(true);
  });

  it("stops after the second 'not now'", () => {
    expect(shouldAskSetupBlocker({ ...stuck, response: response(null, 2, daysAgo(60)) })).toBe(false);
  });

  it("still respects the account rules when there is a row", () => {
    expect(shouldAskSetupBlocker({ ...stuck, overlayInObs: true, response: response(null, 0, null) })).toBe(false);
  });
});
