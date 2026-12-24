import { describe, expect, it, spyOn } from "bun:test";
import * as sentry from "@repo/sentry";
import { createLiveDiagnosticsRetention, ORPHAN_GRACE_MS, type RetentionDeps } from "./retention";

const NOW = Date.parse("2026-12-18T12:00:00.000Z");
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const OLD = NOW - ORPHAN_GRACE_MS - 1;

type Row = { id: string; ref: string; user_id: string; files: { name: string }[]; expires_at: number };

function harness(initialRows: Row[], initialObjects: { path: string; createdAt: number }[], overrides: Partial<RetentionDeps> = {}) {
  const rows = [...initialRows];
  const objects = new Map(initialObjects.map((o) => [o.path, o.createdAt]));
  const deps: RetentionDeps = {
    listExpired: async (now, limit) => rows.filter((r) => r.expires_at < now.getTime()).slice(0, limit) as never,
    deleteRows: async (ids) => {
      for (const id of ids) rows.splice(rows.findIndex((r) => r.id === id), 1);
    },
    listFiles: async () => [...objects.entries()].map(([path, createdAt]) => ({ path, createdAt })),
    existingRefs: async (refs) => refs.filter((ref) => rows.some((r) => r.ref === ref)),
    removeFiles: async (paths) => {
      for (const path of paths) objects.delete(path);
    },
    now: () => NOW,
    ...overrides,
  };
  return { retention: createLiveDiagnosticsRetention(deps), rows, objects };
}

describe("live diagnostics retention", () => {
  it("works through more than one batch, and stops between two of them when the job is stopped", async () => {
    const many = Array.from({ length: 250 }, (_, i) => ({ id: `${i}`, ref: `SWD-${i}`, user_id: U1, files: [{ name: "info.txt.gz" }], expires_at: NOW - 1 }));
    expect(await harness(many, []).retention.run()).toEqual({ expired: 250, orphans: 0 });

    const stopped = harness(many, [], {
      deleteRows: async (ids) => {
        for (const id of ids) stopped.rows.splice(stopped.rows.findIndex((row) => row.id === id), 1);
        void stopped.retention.stop();
      },
    });
    expect((await stopped.retention.run()).expired).toBe(100);
    expect(stopped.rows).toHaveLength(150);
  });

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
    expect(await retention.run()).toEqual({ expired: 1, orphans: 0 });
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
    expect(await retention.run()).toEqual({ expired: 0, orphans: 2 });
    expect([...objects.keys()].sort()).toEqual(
      [`${U1}/SWD-KEEP-0000/info.txt.gz`, `${U2}/SWD-NEW0-0000/info.txt.gz`, `${U2}/SWD-NOTM-0000/info.txt.gz`].sort(),
    );
  });

  it("keeps an expired row when its files can't be removed, and still removes the files without a row", async () => {
    const reported = spyOn(sentry, "reportError").mockImplementation(() => {});
    let failing = true;
    const { retention, rows, objects } = harness(
      [{ id: "1", ref: "SWD-AAAA-AAAA", user_id: U1, files: [{ name: "info.txt.gz" }], expires_at: NOW - 1 }],
      [
        { path: `${U1}/SWD-AAAA-AAAA/info.txt.gz`, createdAt: OLD },
        { path: `${U2}/SWD-GONE-0000/info.txt.gz`, createdAt: OLD },
      ],
      {
        removeFiles: async (paths) => {
          if (failing && paths.some((path) => path.includes("AAAA"))) throw new Error("storage down");
          for (const path of paths) objects.delete(path);
        },
      },
    );
    await retention.runAndReport();
    expect(rows).toHaveLength(1);
    expect([...objects.keys()]).toEqual([`${U1}/SWD-AAAA-AAAA/info.txt.gz`]);
    expect(reported.mock.calls.map(([, context]) => context)).toEqual(["live-diagnostics.retention"]);
    failing = false;
    expect((await retention.run()).expired).toBe(1);
    expect(rows).toHaveLength(0);
  });
});
