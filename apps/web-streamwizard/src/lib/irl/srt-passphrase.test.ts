import { describe, expect, test } from "bun:test";
import { generateSrtPassphrase, passphraseFieldState, srtPassphraseProblem } from "./srt-passphrase";

const KEY = "a3f9c2e17b4d5a6c8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d";
/** All we keep of the key that can be read. */
const PREFIX = KEY.slice(0, 8);

describe("srtPassphraseProblem", () => {
  test("an own passphrase is 16 to 79 characters, whatever its mix", () => {
    expect(srtPassphraseProblem("abcdefghijklmnop", PREFIX)).toBeNull();
    expect(srtPassphraseProblem("a".repeat(79), PREFIX)).toBeNull();
    // Many kinds of characters don't make up for length.
    expect(srtPassphraseProblem("Abcdefg12!xyz#5", PREFIX)).toContain("16 to 79");
    expect(srtPassphraseProblem("Abcdefgh12", PREFIX)).toContain("16 to 79");
    expect(srtPassphraseProblem("a".repeat(80), PREFIX)).toContain("16 to 79");
  });

  test("printable ASCII only: no spaces, tabs or accents", () => {
    expect(srtPassphraseProblem("Abcdef 1234567890", PREFIX)).toContain("No spaces");
    expect(srtPassphraseProblem("Abcdef\t1234567890", PREFIX)).toContain("No spaces");
    expect(srtPassphraseProblem("Abcdéf1234567890", PREFIX)).toContain("No spaces");
    expect(srtPassphraseProblem("A1!~`{}|\\^_&?#%/", PREFIX)).toBeNull();
  });

  test("refuses the stream key, a passphrase holding it, and the start of it", () => {
    expect(srtPassphraseProblem(KEY, PREFIX)).toContain("stream key");
    expect(srtPassphraseProblem(`X!${KEY}`, PREFIX)).toContain("stream key");
    expect(srtPassphraseProblem(KEY.slice(0, 24), PREFIX)).toContain("stream key");
  });

  test("refuses any part of a key that is still on the page", () => {
    const parts = [KEY.slice(1), KEY.slice(-32), KEY.slice(20, 36)];
    for (const part of parts) {
      expect(srtPassphraseProblem(part, PREFIX, KEY)).toContain("stream key");
      expect(passphraseFieldState(part, null, PREFIX, KEY).canSave).toBe(false);
    }
    expect(srtPassphraseProblem(generateSrtPassphrase(), PREFIX, KEY)).toBeNull();
  });

  test("a key without a known start only has the other rules", () => {
    expect(srtPassphraseProblem("abcdefghijklmnop", "")).toBeNull();
  });
});

describe("generateSrtPassphrase", () => {
  test("32 characters from [A-Za-z0-9] that pass the rules", () => {
    for (let i = 0; i < 200; i++) {
      const passphrase = generateSrtPassphrase();
      expect(passphrase).toMatch(/^[A-Za-z0-9]{32}$/);
      expect(srtPassphraseProblem(passphrase, PREFIX)).toBeNull();
    }
  });

  test("differs every time and uses the whole alphabet about evenly", () => {
    const seen = new Set<string>();
    const counts = new Map<string, number>();
    for (let i = 0; i < 2000; i++) {
      const passphrase = generateSrtPassphrase();
      seen.add(passphrase);
      for (const char of passphrase) counts.set(char, (counts.get(char) ?? 0) + 1);
    }
    expect(seen.size).toBe(2000);
    expect(counts.size).toBe(62);
    // 64000 characters over 62: about 1032 each. Without dropping the high
    // bytes the first 8 characters would come up about 25% more often.
    for (const count of counts.values()) expect(Math.abs(count - 1032)).toBeLessThan(200);
  });
});

describe("passphraseFieldState", () => {
  test("empty field with nothing saved: off, nothing to save, no error", () => {
    expect(passphraseFieldState("", null, PREFIX)).toEqual({ problem: null, changed: false, canSave: false });
  });

  test("a generated passphrase can be saved", () => {
    expect(passphraseFieldState(generateSrtPassphrase(), null, PREFIX).canSave).toBe(true);
  });

  test("the saved passphrase itself can't be saved again", () => {
    expect(passphraseFieldState("abcdefghijklmnop", "abcdefghijklmnop", PREFIX).canSave).toBe(false);
  });

  test("an invalid value shows its problem and can't be saved", () => {
    const state = passphraseFieldState("too short", null, PREFIX);
    expect(state.problem).toContain("16 to 79");
    expect(state.canSave).toBe(false);
  });

  test("clearing a saved passphrase is a change, but Save stays off (Turn off does that)", () => {
    expect(passphraseFieldState("", "abcdefghijklmnop", PREFIX)).toEqual({ problem: null, changed: true, canSave: false });
  });
});
