import { describe, expect, it, mock } from "bun:test";
import type { RetentionDeps } from "@/jobs/live-diagnostics-retention";

// Same process-wide mock shape as the other rest-api job tests: the live
// instance at the bottom of the module imports these; the tests pass their own deps.
const reported: string[] = [];
mock.module("@repo/sentry", () => ({
  reportError: (_error: unknown, context: string) => {
    reported.push(context);
  },
}));
mock.module("@/env", () => ({ env: {} }));
mock.module("@repo/supabase", () => ({ supabase: {} }));

const { createLiveDiagnosticsRetention, ORPHAN_GRACE_MS } = await import("@/jobs/live-diagnostics-retention");

const NOW = Date.parse("2026-12-18T12:00:00.000Z");
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const OLD = NOW - ORPHAN_GRACE_MS - 1;

type Row = { id: string; ref: string; user_id: string; files: { name: string }[]; expires_at: number };

function harness(initialRows: Row[], initialObjects: { path: string; createdAt: number }[], overrides: Partial<RetentionDeps> = {}) {
  const rows = [...initialRows];
  const objects = new Map(initialObjects.map((o) => [o.path, o.createdAt]));
  const deps: RetentionDeps = {
    listExpired: async (nowIso, limit) => rows.filter((r) => r.expires_at < Date.parse(nowIso)).slice(0, limit),
    deleteRows: async (ids) => {
      for (const id of ids) rows.splice(rows.findIndex((r) => r.id === id), 1);
    },
    listObjects: async () => [...objects.entries()].map(([path, createdAt]) => ({ path, createdAt })),
    existingRefs: async (refs) => refs.filter((ref) => rows.some((r) => r.ref === ref)),
    removeObjects: async (paths) => {
      for (const path of paths) objects.delete(path);
    },
    now: () => NOW,
    ...overrides,
  };
  return { retention: createLiveDiagnosticsRetention(deps), rows, objects };
}

describe("live diagnostics retention", () => {
  it("deletes expired bundles with their objects and keeps the rest", async () => {
    const { retention, rows, objects } = harness(
      [
        { id: "1", ref: "SWD-AAAA-AAAA", user_id: U1, files: [{ name: "info.txt.gz" }, { name: "app-log.txt.gz" }], expires_at: NOW - 1 },
        { id: "2", ref: "SWD-BBBB-BBBB", user_id: U2, files: [{ name: "info.txt.gz" }], expires_at: NOW + 1 },
      ],
      [
        { path: `${U1}/SWD-AAAA-AAAA/info.txt.gz`, createdAt: OLD },
        { path: `${U1}/SWD-AAAA-AAAA/app-log.txt.gz`, createdAt: OLD },
        { path: `${U2}/SWD-BBBB-BBBB/info.txt.gz`, createdAt: OLD },
      ],
    );
    expect(await retention.tick()).toEqual({ expired: 1, orphans: 0 });
    expect(rows.map((r) => r.id)).toEqual(["2"]);
    expect([...objects.keys()]).toEqual([`${U2}/SWD-BBBB-BBBB/info.txt.gz`]);
  });

  it("removes old objects whose row is gone, not new ones", async () => {
    const { retention, objects } = harness(
      [{ id: "1", ref: "SWD-KEEP-0000", user_id: U1, files: [{ name: "info.txt.gz" }], expires_at: NOW + 1 }],
      [
        { path: `${U1}/SWD-KEEP-0000/info.txt.gz`, createdAt: OLD },
        { path: `${U2}/SWD-GONE-0000/info.txt.gz`, createdAt: OLD },
        { path: `${U2}/SWD-GONE-0000/crash.txt.gz`, createdAt: OLD },
        // An upload whose row is not inserted yet.
        { path: `${U2}/SWD-NEW0-0000/info.txt.gz`, createdAt: NOW - 1000 },
        { path: `${U2}/SWD-NOTM-0000/info.txt.gz`, createdAt: Number.NaN },
      ],
    );
    expect(await retention.tick()).toEqual({ expired: 0, orphans: 2 });
    expect([...objects.keys()].sort()).toEqual(
      [`${U1}/SWD-KEEP-0000/info.txt.gz`, `${U2}/SWD-NEW0-0000/info.txt.gz`, `${U2}/SWD-NOTM-0000/info.txt.gz`].sort(),
    );
  });

  it("keeps an expired row when its objects can't be removed, and still sweeps", async () => {
    reported.length = 0;
    let failing = true;
    const { retention, rows } = harness(
      [{ id: "1", ref: "SWD-AAAA-AAAA", user_id: U1, files: [{ name: "info.txt.gz" }], expires_at: NOW - 1 }],
      [],
      {
        removeObjects: async () => {
          if (failing) throw new Error("storage down");
        },
      },
    );
    expect(await retention.tick()).toEqual({ expired: 0, orphans: 0 });
    expect(rows).toHaveLength(1);
    expect(reported).toEqual(["live-diagnostics-retention: expired"]);
    failing = false;
    expect((await retention.tick()).expired).toBe(1);
    expect(rows).toHaveLength(0);
  });
});
