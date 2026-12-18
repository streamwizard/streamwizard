import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { decryptToken } from "@repo/supabase/crypto";
import {
  getLiveDiagnosticsSecretRows,
  insertLiveDiagnostics,
  liveDiagnosticsPath,
  SecretTableError,
} from "@repo/supabase/queries/live/diagnostics";
import { holdsSecret } from "@repo/schemas/redact";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { accountHasLiveAccess } from "@/modules/live-sessions/access";
import {
  type BundleFile,
  type DiagnosticsMeta,
  scanGzip,
  MAX_FILE_TEXT_BYTES,
  MAX_TOTAL_TEXT_BYTES,
  newDiagnosticsRef,
  parseBundle,
} from "@/modules/live-diagnostics/bundle";
import { removeDiagnosticsObjects, uploadDiagnosticsFile } from "@/modules/live-diagnostics/storage";

// POST /api/live/diagnostics: check a bundle, then store its files in the
// live-diagnostics bucket and one live_diagnostics row. Nothing here logs or
// reports a file's content, the note or a secret: errors carry the user id
// and a generic message only.

const HOUR_MS = 60 * 60 * 1000;
const hourly = new AttemptLimiter({ windowMs: HOUR_MS });
const daily = new AttemptLimiter({ windowMs: 24 * HOUR_MS });
const PER_HOUR = 3;
const PER_DAY = 10;
/** A ref clash is 1 in 2^40 per pair; a third in a row means something else is wrong. */
const REF_TRIES = 3;

/** Tests only. */
export function resetLiveDiagnosticsLimits(): void {
  hourly.clear();
  daily.clear();
}

export type AdmitDiagnosticsResult =
  | { ok: true }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number }
  | { ok: false; reason: "no_access" | "failed" };

export type SubmitDiagnosticsResult =
  | { ok: true; ref: string }
  | { ok: false; reason: "bad_request"; error: string }
  | { ok: false; reason: "secret"; file: string }
  | { ok: false; reason: "too_large" | "failed" };

const failed = { ok: false, reason: "failed" } as const;

/** Counts the attempt against both windows before any work; nothing counted when either is full. */
function takeAttempt(userId: string): number | null {
  const key = `user:${userId}`;
  const waitHour = hourly.take([{ key, limit: PER_HOUR }]);
  if (waitHour !== null) return waitHour;
  const waitDay = daily.take([{ key, limit: PER_DAY }]);
  if (waitDay !== null) hourly.refund([key]);
  return waitDay;
}

/**
 * The user's own secrets in plain text, or null when one can't be read or
 * decrypted. The report names the table, never the error itself: a failed
 * decrypt must not carry anything secret.
 */
async function loadOwnSecrets(userId: string): Promise<string[] | null> {
  let table = "unknown";
  try {
    const rows = await getLiveDiagnosticsSecretRows(supabase, userId, new Date().toISOString());
    const plain = [...rows.plain];
    for (const s of rows.encrypted) {
      table = s.table;
      plain.push(decryptToken(s.ciphertext, s.iv, s.tag));
    }
    return plain;
  } catch (error) {
    if (error instanceof SecretTableError) table = error.table;
    reportError(new Error("loading the user's secrets failed"), `live-diagnostics: secrets (${table})`, { userId, table });
    return null;
  }
}

/** Uploads every file under `ref`, then inserts the row. Removes what it uploaded when a step fails. */
async function store(userId: string, ref: string, meta: DiagnosticsMeta, files: BundleFile[]): Promise<"ok" | "ref_taken"> {
  const uploaded: string[] = [];
  try {
    for (const file of files) {
      const path = liveDiagnosticsPath(userId, ref, file.name);
      await uploadDiagnosticsFile(path, file.body);
      uploaded.push(path);
    }
    const { error } = await insertLiveDiagnostics(supabase, toRow(userId, ref, meta, files));
    if (error?.code === "23505") {
      await cleanUp(userId, uploaded);
      return "ref_taken";
    }
    // Only the code: a constraint error's detail repeats the row, note included.
    if (error) throw new Error(`live_diagnostics insert failed: ${error.code}`);
    return "ok";
  } catch (error) {
    await cleanUp(userId, uploaded);
    throw error;
  }
}

async function cleanUp(userId: string, paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  // On failure the retention job's orphan sweep removes them later.
  await removeDiagnosticsObjects(paths).catch((error) => reportError(error, "live-diagnostics: clean up", { userId }));
}

function toRow(userId: string, ref: string, meta: DiagnosticsMeta, files: BundleFile[]) {
  return {
    ref,
    user_id: userId,
    app_version: meta.app_version,
    device: meta.device,
    android: meta.android,
    note: meta.note?.trim() || null,
    includes_location: meta.includes_location,
    files: files.map((f) => ({ name: f.name, kind: f.kind, size_bytes: f.body.size, from_ms: f.from_ms, to_ms: f.to_ms })),
    size_bytes: files.reduce((sum, f) => sum + f.body.size, 0),
  };
}

/**
 * Runs before the body is read: counts the attempt, then checks Live access,
 * so a refused request never makes the server take in up to 25 MiB.
 */
export async function admitDiagnostics(userId: string): Promise<AdmitDiagnosticsResult> {
  const wait = takeAttempt(userId);
  if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };
  try {
    return (await accountHasLiveAccess(userId)) ? { ok: true } : { ok: false, reason: "no_access" };
  } catch (error) {
    reportError(error, "live-diagnostics: access", { userId });
    return failed;
  }
}

/** The bundle of a user admitDiagnostics let in. */
export async function submitDiagnostics(userId: string, readForm: () => Promise<FormData>): Promise<SubmitDiagnosticsResult> {
  let form: FormData;
  try {
    form = await readForm();
  } catch {
    return { ok: false, reason: "bad_request", error: "Expected multipart/form-data" };
  }
  const bundle = await parseBundle(form);
  if (!bundle.ok) return { ok: false, reason: "bad_request", error: bundle.error };

  const ownSecrets = await loadOwnSecrets(userId);
  if (!ownSecrets) return failed;

  // The free-text meta fields can hold a pasted key too; the 422 names the field.
  const { meta } = bundle;
  for (const field of ["note", "device", "app_version", "android"] as const) {
    const value = meta[field];
    if (value && holdsSecret(value, ownSecrets)) return { ok: false, reason: "secret", file: field };
  }

  // One file at a time, scanned as it inflates: no whole file is held in memory.
  let total = 0;
  for (const file of bundle.files) {
    const scanned = await scanGzip(file.body, Math.min(MAX_FILE_TEXT_BYTES, MAX_TOTAL_TEXT_BYTES - total), ownSecrets);
    if (!scanned.ok) {
      if (scanned.reason === "too_large") return { ok: false, reason: "too_large" };
      if (scanned.reason === "secret") return { ok: false, reason: "secret", file: file.name };
      return { ok: false, reason: "bad_request", error: `${file.name} is not gzip` };
    }
    total += scanned.bytes;
  }

  try {
    for (let i = 0; i < REF_TRIES; i++) {
      const ref = newDiagnosticsRef();
      if ((await store(userId, ref, bundle.meta, bundle.files)) === "ok") return { ok: true, ref };
    }
    reportError(new Error("diagnostics ref kept clashing"), "live-diagnostics: store", { userId });
  } catch (error) {
    reportError(error, "live-diagnostics: store", { userId });
  }
  return failed;
}
