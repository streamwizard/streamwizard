import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { decryptToken } from "@repo/supabase/crypto";
import {
  getLiveDiagnosticsSecretRows,
  insertLiveDiagnostics,
  liveDiagnosticsPath,
} from "@repo/supabase/queries/live/diagnostics";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { accountHasLiveAccess } from "@/modules/live-sessions/access";
import {
  type BundleFile,
  type DiagnosticsMeta,
  holdsSecret,
  inflateCapped,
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

export type SubmitDiagnosticsResult =
  | { ok: true; ref: string }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number }
  | { ok: false; reason: "bad_request"; error: string }
  | { ok: false; reason: "secret"; file: string }
  | { ok: false; reason: "no_access" | "too_large" | "failed" };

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

/** The user's own secrets in plain text. Throws when one can't be read. */
async function loadOwnSecrets(userId: string): Promise<string[]> {
  const rows = await getLiveDiagnosticsSecretRows(supabase, userId, new Date().toISOString());
  return [...rows.plain, ...rows.encrypted.map((s) => decryptToken(s.ciphertext, s.iv, s.tag))];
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

export async function submitDiagnostics(userId: string, readForm: () => Promise<FormData>): Promise<SubmitDiagnosticsResult> {
  const wait = takeAttempt(userId);
  if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };

  try {
    if (!(await accountHasLiveAccess(userId))) return { ok: false, reason: "no_access" };
  } catch (error) {
    reportError(error, "live-diagnostics: access", { userId });
    return failed;
  }

  let form: FormData;
  try {
    form = await readForm();
  } catch {
    return { ok: false, reason: "bad_request", error: "Expected multipart/form-data" };
  }
  const bundle = await parseBundle(form);
  if (!bundle.ok) return { ok: false, reason: "bad_request", error: bundle.error };

  let ownSecrets: string[];
  try {
    ownSecrets = await loadOwnSecrets(userId);
  } catch {
    // Not the error itself: a failed decrypt must not carry anything secret.
    reportError(new Error("loading the user's secrets failed"), "live-diagnostics: secrets", { userId });
    return failed;
  }

  // One file at a time: at most one decompressed file is held at once.
  let total = 0;
  for (const file of bundle.files) {
    const inflated = await inflateCapped(file.body, Math.min(MAX_FILE_TEXT_BYTES, MAX_TOTAL_TEXT_BYTES - total));
    if (!inflated.ok) {
      return inflated.reason === "too_large"
        ? { ok: false, reason: "too_large" }
        : { ok: false, reason: "bad_request", error: `${file.name} is not gzip` };
    }
    total += inflated.bytes;
    if (holdsSecret(inflated.text, ownSecrets)) return { ok: false, reason: "secret", file: file.name };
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
