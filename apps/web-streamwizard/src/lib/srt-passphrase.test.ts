import { describe, expect, test } from "bun:test";
import { generateSrtPassphrase, srtPassphraseProblem } from "./srt-passphrase";

const KEY = "a3f9c2e17b4d5a6c8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d";

describe("srtPassphraseProblem", () => {
  test("accepts 3 of 4 character classes from 10 characters", () => {
    expect(srtPassphraseProblem("Abcdefgh12", KEY)).toBeNull();
    expect(srtPassphraseProblem("abcdefg12!", KEY)).toBeNull();
    expect(srtPassphraseProblem("ABCDEFG12!", KEY)).toBeNull();
  });

  test("accepts any 16+ characters, even one class", () => {
    expect(srtPassphraseProblem("abcdefghijklmnop", KEY)).toBeNull();
  });

  test("refuses fewer than 3 classes under 16 characters", () => {
    expect(srtPassphraseProblem("abcdefghijklmno", KEY)).toContain("Too weak");
    expect(srtPassphraseProblem("abcdefgh1234", KEY)).toContain("Too weak");
  });

  test("length is 10 to 79 (libsrt)", () => {
    expect(srtPassphraseProblem("Abcdefg12", KEY)).toContain("10 to 79");
    expect(srtPassphraseProblem("A1!" + "a".repeat(76), KEY)).toBeNull();
    expect(srtPassphraseProblem("A1!" + "a".repeat(77), KEY)).toContain("10 to 79");
  });

  test("printable ASCII only: no spaces, tabs or accents", () => {
    expect(srtPassphraseProblem("Abcdef 12345", KEY)).toContain("No spaces");
    expect(srtPassphraseProblem("Abcdef\t12345", KEY)).toContain("No spaces");
    expect(srtPassphraseProblem("Abcdéf12345", KEY)).toContain("No spaces");
    expect(srtPassphraseProblem("A1!~`{}|\\^_", KEY)).toBeNull();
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
