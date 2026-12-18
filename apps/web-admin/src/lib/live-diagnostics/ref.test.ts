import { describe, expect, it } from "bun:test";
import { normalizeDiagnosticsRef } from "./ref";

describe("normalizeDiagnosticsRef", () => {
  it("takes any case, with or without dashes and prefix", () => {
    for (const input of ["SWD-7K3M-Q9XA", "swd-7k3m-q9xa", "SWD7K3MQ9XA", "7K3M-Q9XA", " 7k3mq9xa ", "swd 7k3m q9xa"]) {
      expect(normalizeDiagnosticsRef(input)).toBe("SWD-7K3M-Q9XA");
    }
  });

  it("reads O as 0 and I, L as 1", () => {
    expect(normalizeDiagnosticsRef("SWD-OOII-LL00")).toBe("SWD-0011-1100");
  });

  it("is null for anything else", () => {
    for (const input of ["", "SWD-7K3M", "SWD-7K3M-Q9XAB", "SWD-7K3M-Q9XU", "hello world"]) {
      expect(normalizeDiagnosticsRef(input)).toBeNull();
    }
  });
});
