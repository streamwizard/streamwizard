import { describe, expect, mock, test } from "bun:test";

// SWIRL-506: the bundle page answers 404 for a ref that can't be one or that
// has no bundle, and sends a loosely typed ref to its canonical URL. The list
// query is faked (pass-through for the rest: bun shares module mocks).

let asked: (string | null)[] = [];
const real = await import("@repo/supabase/queries/live/diagnostics");
mock.module("@repo/supabase/queries/live/diagnostics", () => ({
  ...real,
  listLiveDiagnostics: async (_client: unknown, ref: string | null) => {
    asked.push(ref);
    return [];
  },
}));

const { default: Page } = await import("./page");
const open = (ref: string) => Page({ params: Promise.resolve({ ref }) });

describe("bundle page", () => {
  test("a ref that can't be one is a 404 without a query", async () => {
    asked = [];
    for (const ref of ["nope", "SWD-7K3M", "SWD-7K3M-Q9XA-EXTRA", "../etc"]) {
      await expect(open(ref)).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    }
    expect(asked).toEqual([]);
  });

  test("a valid ref with no bundle is a 404", async () => {
    asked = [];
    await expect(open("SWD-7K3M-Q9XA")).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    expect(asked).toEqual(["SWD-7K3M-Q9XA"]);
  });

  test("a loosely typed ref goes to the canonical URL", async () => {
    await expect(open("swd 7k3m q9xa")).rejects.toMatchObject({ digest: expect.stringContaining("NEXT_REDIRECT;replace;/live-diagnostics/SWD-7K3M-Q9XA") });
  });
});
