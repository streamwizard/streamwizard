import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import {
  deleteLiveDiagnosticsByIds,
  listExistingLiveDiagnosticsRefs,
  listExpiredLiveDiagnostics,
  liveDiagnosticsPath,
} from "@repo/supabase/queries/live/diagnostics";
import { listDiagnosticsObjects, removeDiagnosticsObjects, type StoredObject } from "@/modules/live-diagnostics/storage";

/**
 * Live diagnostics retention (SWIRL-497), hourly:
 * - bundles past expires_at (30 days): their objects, then their rows. A
 *   failed row delete leaves the row for the next run.
 * - objects whose ref has no row: a deleted account (rows cascade with the
 *   user) or an upload whose clean-up failed. Objects younger than
 *   ORPHAN_GRACE_MS are skipped: an upload in progress has its objects
 *   before its row.
 */
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
const FIRST_SWEEP_DELAY_MS = 60 * 1000;
export const ORPHAN_GRACE_MS = 60 * 60 * 1000;
const EXPIRED_BATCH = 100;
const REF_BATCH = 100;

export interface RetentionResult {
  expired: number;
  orphans: number;
}

export interface RetentionDeps {
  listExpired: (nowIso: string, limit: number) => Promise<{ id: string; ref: string; user_id: string; files: { name: string }[] }[]>;
  deleteRows: (ids: string[]) => Promise<void>;
  listObjects: () => Promise<StoredObject[]>;
  existingRefs: (refs: string[]) => Promise<string[]>;
  removeObjects: (paths: string[]) => Promise<void>;
  now?: () => number;
}

export function createLiveDiagnosticsRetention(deps: RetentionDeps) {
  const now = deps.now ?? Date.now;
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<RetentionResult> | null = null;

  async function removeExpired(result: RetentionResult): Promise<void> {
    const nowIso = new Date(now()).toISOString();
    // Bounded: a delete that silently keeps its rows must not spin.
    for (let i = 0; i < 50; i++) {
      const rows = await deps.listExpired(nowIso, EXPIRED_BATCH);
      if (rows.length === 0) return;
      await deps.removeObjects(rows.flatMap((r) => r.files.map((f) => liveDiagnosticsPath(r.user_id, r.ref, f.name))));
      await deps.deleteRows(rows.map((r) => r.id));
      result.expired += rows.length;
      if (rows.length < EXPIRED_BATCH) return;
    }
  }

  async function removeOrphans(result: RetentionResult): Promise<void> {
    const cutoff = now() - ORPHAN_GRACE_MS;
    // A NaN time (storage gave none) is not "old": such an object waits.
    const old = (await deps.listObjects()).filter((o) => o.createdAt < cutoff);
    const refOf = (o: StoredObject) => o.path.split("/")[1] ?? "";
    const refs = [...new Set(old.map(refOf))];
    const existing = new Set<string>();
    for (let i = 0; i < refs.length; i += REF_BATCH) {
      for (const ref of await deps.existingRefs(refs.slice(i, i + REF_BATCH))) existing.add(ref);
    }
    const orphans = old.filter((o) => !existing.has(refOf(o))).map((o) => o.path);
    if (orphans.length > 0) await deps.removeObjects(orphans);
    result.orphans += orphans.length;
  }

  async function run(): Promise<RetentionResult> {
    const result: RetentionResult = { expired: 0, orphans: 0 };
    await removeExpired(result).catch((error) => reportError(error, "live-diagnostics-retention: expired"));
    await removeOrphans(result).catch((error) => reportError(error, "live-diagnostics-retention: orphans"));
    return result;
  }

  function tick(): Promise<RetentionResult> {
    if (inFlight) return inFlight;
    inFlight = run().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  function start(): void {
    if (timer) return;
    const go = () =>
      tick().then((r) => {
        if (r.expired || r.orphans) console.log(`[live-diagnostics-retention] expired ${r.expired}, orphans ${r.orphans}`);
      });
    setTimeout(go, FIRST_SWEEP_DELAY_MS).unref?.();
    timer = setInterval(go, SWEEP_INTERVAL_MS);
    timer.unref?.();
  }

  function stop(): void {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { tick, start, stop };
}

export const liveDiagnosticsRetention = createLiveDiagnosticsRetention({
  listExpired: async (nowIso, limit) => {
    const { data, error } = await listExpiredLiveDiagnostics(supabase, nowIso, limit);
    if (error) throw error;
    return (data ?? []).map((r) => ({ ...r, files: Array.isArray(r.files) ? (r.files as { name: string }[]) : [] }));
  },
  deleteRows: async (ids) => {
    const { error } = await deleteLiveDiagnosticsByIds(supabase, ids);
    if (error) throw error;
  },
  // shortcut: lists the whole bucket folder by folder every hour; fine for
  // a few hundred bundles, move to a storage.objects query if it grows.
  listObjects: () => listDiagnosticsObjects(),
  existingRefs: async (refs) => {
    const { data, error } = await listExistingLiveDiagnosticsRefs(supabase, refs);
    if (error) throw error;
    return (data ?? []).map((r) => r.ref);
  },
  removeObjects: removeDiagnosticsObjects,
});
