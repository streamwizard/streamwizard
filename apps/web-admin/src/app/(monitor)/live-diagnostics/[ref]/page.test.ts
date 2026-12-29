import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { isValidElement, type ReactNode } from "react";
import type { LiveDiagnosticsListRow } from "@repo/supabase/queries/live/diagnostics";
import { BundleHeader } from "@/components/live-diagnostics/bundle-details";
import { keepAdminLog } from "@/lib/admin-log/test-admin-log";

// The bundle page: which address it takes, and that opening one is in the admin
// log before anything of it shows.

const REF = "SWD-7K3M-Q9XA";
const USER = "4f1b6a52-6a43-4b8e-9d0e-000000000001";
const ADMIN = "9d0e6a52-6a43-4b8e-9d0e-000000000009";
const NOT_FOUND = { digest: "NEXT_HTTP_ERROR_FALLBACK;404" };

const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({ ...realAssertAdmin, assertAdmin: async () => ADMIN }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, createAdminClient: () => ({}), supabaseAdmin: {} }));
const report = spyOn(await import("@repo/sentry"), "reportError").mockImplementation(() => {});
const { rows: logRows, insert: insertLogRow } = await keepAdminLog();

let asked: unknown[] = [];
let stored: LiveDiagnosticsListRow[] = [];
const list = spyOn(await import("@repo/supabase/queries/live/diagnostics"), "listLiveDiagnostics").mockImplementation(async (_client, filter) => {
  asked.push(filter);
  return stored;
});
afterAll(() => {
  list.mockRestore();
  report.mockRestore();
});
beforeEach(() => {
  asked = [];
  stored = [];
});

const { default: Page } = await import("./page");
const open = (ref: string) => Page({ params: Promise.resolve({ ref }) });

/** Every component in the page's own markup. */
function parts(node: ReactNode): unknown[] {
  if (Array.isArray(node)) return node.flatMap(parts);
  if (!isValidElement<{ children?: ReactNode }>(node)) return [];
  return [node.type, ...parts(node.props.children)];
}

describe("the address", () => {
  test("a ref that can't be one is a 404 without a query", async () => {
    for (const ref of ["nope", "SWD-7K3M", "SWD-7K3M-Q9XA-EXTRA", "../etc"]) {
      await expect(open(ref)).rejects.toMatchObject(NOT_FOUND);
    }
    expect(asked).toEqual([]);
  });

  test("a valid ref with no bundle is a 404, and nothing was opened", async () => {
    await expect(open(REF)).rejects.toMatchObject(NOT_FOUND);
    expect(asked).toEqual([{ ref: REF }]);
    expect(logRows).toEqual([]);
  });

  test("a loosely typed ref goes to the canonical URL", async () => {
    await expect(open("swd 7k3m q9xa")).rejects.toMatchObject({ digest: expect.stringContaining(`NEXT_REDIRECT;replace;/live-diagnostics/${REF}`) });
  });
});

describe("opening a bundle", () => {
  beforeEach(() => {
    stored = [{ ref: REF, user_id: USER } as LiveDiagnosticsListRow];
  });

  test("shows nothing of it when the admin log can't take the row", async () => {
    // Another bundle than below: a row is written once an hour.
    const ref = "SWD-7K3M-Q9XB";
    stored = [{ ref, user_id: USER } as LiveDiagnosticsListRow];
    insertLogRow.mockRejectedValueOnce(new Error("no such table"));
    expect(parts(await open(ref))).not.toContain(BundleHeader);
  });

  test("adds a row: who opened whose bundle", async () => {
    expect(parts(await open(REF))).toContain(BundleHeader);
    expect(logRows).toEqual([{ actor_user_id: ADMIN, action: "live-diagnostics.open", subject_user_id: USER, target: REF, result: "done" }]);
  });
});
