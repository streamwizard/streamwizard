import { describe, expect, it } from "bun:test";
import { DIAGNOSTICS_REF } from "@repo/schemas/live-diagnostics";
import { newDiagnosticsRef } from "./bundle";

describe("newDiagnosticsRef", () => {
  it("is SWD- and two groups of 4 Crockford base32 characters, spread over the alphabet", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const ref = newDiagnosticsRef();
      expect(ref).toMatch(DIAGNOSTICS_REF);
      for (const char of ref.slice(4).replace("-", "")) seen.add(char);
    }
    // No I, L, O or U; every one of the 32 others shows up.
    expect(seen.size).toBe(32);
  });
});
