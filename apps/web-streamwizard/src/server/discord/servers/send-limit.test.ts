import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { countSend, maySend, resetSends } from "./send-limit";

const [GUILD, OTHER] = ["500000000000000021", "500000000000000022"];
const MINUTE = 60_000;
const START = Date.parse("2026-12-24T12:00:00.000Z");

beforeEach(() => {
  setSystemTime(START);
  resetSends();
});
afterEach(() => void setSystemTime());

/** Somebody who keeps pressing. How many of them go out? */
function press(guildId: string, times: number, every: number): number {
  let sent = 0;
  for (let i = 0; i < times; i++) {
    if (maySend(guildId)) sent++;
    setSystemTime(Date.now() + every);
  }
  return sent;
}

test("somebody who changes a message and looks at it every half minute never hits it", () => {
  expect(press(GUILD, 120, 30_000)).toBe(120);
});

test("a script gets a few minutes' worth, and the rest is refused until ten minutes later", () => {
  expect(press(GUILD, 500, 1_000)).toBe(30);
  expect(() => countSend(GUILD)).toThrow("Try again in 10 minutes.");
  // Another server doesn't notice.
  expect(() => countSend(OTHER)).not.toThrow();
  setSystemTime(START + 10 * MINUTE);
  expect(() => countSend(GUILD)).not.toThrow();
});
