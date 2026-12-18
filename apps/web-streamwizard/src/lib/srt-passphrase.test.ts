import { describe, expect, test } from "bun:test";
import { generateSrtPassphrase, passphraseFieldState, srtPassphraseProblem } from "./srt-passphrase";

const KEY = "a3f9c2e17b4d5a6c8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d";

describe("srtPassphraseProblem", () => {
  test("an own passphrase is 16 to 79 characters, whatever its mix", () => {
    expect(srtPassphraseProblem("abcdefghijklmnop", KEY)).toBeNull();
    expect(srtPassphraseProblem("a".repeat(79), KEY)).toBeNull();
    // 3 of 4 classes no longer make up for length (offline guessing of a captured handshake).
    expect(srtPassphraseProblem("Abcdefg12!xyz#5", KEY)).toContain("16 to 79");
    expect(srtPassphraseProblem("Abcdefgh12", KEY)).toContain("16 to 79");
    expect(srtPassphraseProblem("a".repeat(80), KEY)).toContain("16 to 79");
  });

  test("printable ASCII only: no spaces, tabs or accents", () => {
    expect(srtPassphraseProblem("Abcdef 1234567890", KEY)).toContain("No spaces");
    expect(srtPassphraseProblem("Abcdef\t1234567890", KEY)).toContain("No spaces");
    expect(srtPassphraseProblem("Abcdéf1234567890", KEY)).toContain("No spaces");
    expect(srtPassphraseProblem("A1!~`{}|\\^_&?#%/", KEY)).toBeNull();
  });

  test("refuses the stream key, a passphrase holding it, or a piece of it", () => {
    expect(srtPassphraseProblem(KEY, KEY)).toContain("stream key");
    expect(srtPassphraseProblem(`X!${KEY}`, KEY)).toContain("stream key");
    expect(srtPassphraseProblem(KEY.slice(4, 24), KEY)).toContain("stream key");
  });
});

describe("generateSrtPassphrase", () => {
  test("32 characters from [A-Za-z0-9] that pass the rules", () => {
    for (let i = 0; i < 200; i++) {
      const p = generateSrtPassphrase();
      expect(p).toMatch(/^[A-Za-z0-9]{32}$/);
      expect(srtPassphraseProblem(p, KEY)).toBeNull();
    }
  });

  test("differs every time and uses the whole alphabet about evenly", () => {
    const seen = new Set<string>();
    const counts = new Map<string, number>();
    for (let i = 0; i < 2000; i++) {
      const p = generateSrtPassphrase();
      seen.add(p);
      for (const ch of p) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    }
    expect(seen.size).toBe(2000);
    expect(counts.size).toBe(62);
    // 64000 characters over 62: about 1032 each. Modulo bias would push the
    // first 8 characters about 25% above the rest.
    for (const n of counts.values()) expect(Math.abs(n - 1032)).toBeLessThan(150);
  });
});

describe("passphraseFieldState", () => {
  test("empty field with nothing saved: off, nothing to save, no error", () => {
    expect(passphraseFieldState("", null, KEY)).toEqual({ problem: null, changed: false, canSave: false });
  });

  test("a generated passphrase can be saved", () => {
    expect(passphraseFieldState(generateSrtPassphrase(), null, KEY).canSave).toBe(true);
  });

  test("the saved passphrase itself can't be saved again", () => {
    expect(passphraseFieldState("abcdefghijklmnop", "abcdefghijklmnop", KEY).canSave).toBe(false);
  });

  test("an invalid value shows its problem and can't be saved", () => {
    const state = passphraseFieldState("too short", null, KEY);
    expect(state.problem).toContain("16 to 79");
    expect(state.canSave).toBe(false);
  });

  test("clearing a saved passphrase is a change, but Save stays off (Turn off does that)", () => {
    expect(passphraseFieldState("", "abcdefghijklmnop", KEY)).toEqual({ problem: null, changed: true, canSave: false });
  });
});
