import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { MAX_BAD_TOKENS_PER_MINUTE, MAX_DIALS_PER_MINUTE } from "@/lib/limits";
import { isRateLimited, recordBadToken } from "./rate-limit";

const START = 1_000_000;

beforeEach(() => {
  setSystemTime(new Date(START));
});
afterEach(() => {
  setSystemTime();
});

const dials = (address: string, times: number) => Array.from({ length: times }, () => isRateLimited(address));

test("dials: every one up to the limit passes, the next one waits until the minute is over", () => {
  expect(dials("dials", MAX_DIALS_PER_MINUTE)).not.toContain(true);
  expect(isRateLimited("dials")).toBe(true);
  expect(isRateLimited("dials-elsewhere")).toBe(false);

  setSystemTime(new Date(START + 59_999));
  expect(isRateLimited("dials")).toBe(true);
  setSystemTime(new Date(START + 60_000));
  expect(isRateLimited("dials")).toBe(false);
});

test("bad tokens: after 20 of them the address waits until the minute is over", () => {
  expect(MAX_BAD_TOKENS_PER_MINUTE).toBe(20);
  for (let i = 0; i < MAX_BAD_TOKENS_PER_MINUTE; i++) {
    expect(isRateLimited("bad")).toBe(false);
    recordBadToken("bad");
  }
  expect(isRateLimited("bad")).toBe(true);
  expect(isRateLimited("bad-elsewhere")).toBe(false);

  setSystemTime(new Date(START + 60_000));
  expect(isRateLimited("bad")).toBe(false);
});
