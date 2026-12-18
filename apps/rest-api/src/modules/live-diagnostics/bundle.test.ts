import { describe, expect, it } from "bun:test";
import { newDiagnosticsRef } from "./bundle";

describe("newDiagnosticsRef", () => {
  it("is SWD- and two groups of 4 Crockford base32 characters, spread over the alphabet", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const ref = newDiagnosticsRef();
      expect(ref).toMatch(/^SWD-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
      for (const ch of ref.slice(4).replace("-", "")) seen.add(ch);
    }
    // No I, L, O or U; every one of the 32 others shows up.
    expect(seen.size).toBe(32);
  });
});
