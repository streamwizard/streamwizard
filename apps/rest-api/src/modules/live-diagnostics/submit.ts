import { reportError } from "@repo/sentry";
import type { LiveDiagnosticsInsert } from "@repo/supabase/queries/live/diagnostics";
import { liveDiagnosticsPath } from "@repo/supabase/queries/live/diagnostics-files";
import type { LiveDiagnosticsSecrets } from "@repo/supabase/queries/live/diagnostics-secrets";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { newDiagnosticsRef, parseBundle, type BundleFile, type DiagnosticsMeta } from "@/modules/live-diagnostics/bundle";
import { scanGzip } from "@/modules/live-diagnostics/scan";
import { createSecretCheck } from "@/modules/live-diagnostics/secret-check";

// Checks a diagnostics bundle, then stores its files and its row. Nothing here
// logs or reports a file, the note or a secret.

const HOUR_MS = 60 * 60 * 1000;
const PER_HOUR = 3;
const PER_DAY = 10;
const MAX_FILE_TEXT_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_TEXT_BYTES = 200 * 1024 * 1024;
/** The chance of a taken reference id is about 1 in 2^40 per bundle. Three in a row means something else is wrong. */
const REF_TRIES = 3;

export interface DiagnosticsIntakeDeps {
  /** Throws when it can't be read. */
  hasLiveAccess: (userId: string) => Promise<boolean>;
  /** Throws an error that holds no secret. */
  getSecrets: (userId: string) => Promise<LiveDiagnosticsSecrets>;
  upload: (path: string, body: Blob) => Promise<void>;
  remove: (paths: string[]) => Promise<void>;
  insert: (row: LiveDiagnosticsInsert) => Promise<"stored" | "ref_taken">;
}

export type AdmitResult =
  | { ok: true }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number }
  | { ok: false; reason: "no_access" | "failed" };

export type SubmitResult =
  | { ok: true; ref: string }
  | { ok: false; reason: "bad_request"; error: string }
  /** `file` is a file's name, or the field of meta it is in. */
  | { ok: false; reason: "secret"; file: string }
  | { ok: false; reason: "too_large" | "failed" };

export type DiagnosticsIntake = ReturnType<typeof createDiagnosticsIntake>;

export function createDiagnosticsIntake(deps: DiagnosticsIntakeDeps) {
  const hourly = new AttemptLimiter({ windowMs: HOUR_MS });
  const daily = new AttemptLimiter({ windowMs: 24 * HOUR_MS });

  /** Seconds to wait, or null when both windows had room. */
  function takeAttempt(userId: string): number | null {
    const key = `user:${userId}`;
    const waitForHour = hourly.take([{ key, limit: PER_HOUR }]);
    if (waitForHour !== null) return waitForHour;
    const waitForDay = daily.take([{ key, limit: PER_DAY }]);
    if (waitForDay !== null) hourly.refund([key]);
    return waitForDay;
  }

  /** Runs before the body is read: counts the attempt and checks Live access. */
  async function admit(userId: string): Promise<AdmitResult> {
    const wait = takeAttempt(userId);
    if (wait !== null) return { ok: false, reason: "rate_limited", retryAfterSeconds: wait };
    try {
      return (await deps.hasLiveAccess(userId)) ? { ok: true } : { ok: false, reason: "no_access" };
    } catch (error) {
      reportError(error, "live-diagnostics.access", { userId });
      return { ok: false, reason: "failed" };
    }
  }

  /** The bundle of a user that admit() let in. */
  async function submit(userId: string, readForm: () => Promise<FormData>): Promise<SubmitResult> {
    let form: FormData;
    try {
      form = await readForm();
    } catch {
      return { ok: false, reason: "bad_request", error: "Expected multipart/form-data" };
    }
    const bundle = await parseBundle(form);
    if (!bundle.ok) return { ok: false, reason: "bad_request", error: bundle.error };
    const { meta, files } = bundle;

    try {
      const refused = await check(meta, files, createSecretCheck(await deps.getSecrets(userId)));
      if (refused) return refused;
      for (let i = 0; i < REF_TRIES; i++) {
        const ref = newDiagnosticsRef();
        if ((await store(userId, ref, meta, files)) === "stored") return { ok: true, ref };
      }
      throw new Error("Every new reference id was taken");
    } catch (error) {
      reportError(error, "live-diagnostics.submit", { userId });
      return { ok: false, reason: "failed" };
    }
  }

  /** Uploads the files, then adds the row. Removes what it uploaded when a step fails. */
  async function store(userId: string, ref: string, meta: DiagnosticsMeta, files: BundleFile[]): Promise<"stored" | "ref_taken"> {
    const uploaded: string[] = [];
    let result: "stored" | "ref_taken" | null = null;
    try {
      for (const { name, body } of files) {
        const path = liveDiagnosticsPath(userId, ref, name);
        await deps.upload(path, body);
        uploaded.push(path);
      }
      result = await deps.insert({
        ...meta,
        note: meta.note?.trim() || null,
        ref,
        user_id: userId,
        files: files.map(({ body: _body, ...file }) => file),
        size_bytes: files.reduce((sum, file) => sum + file.size_bytes, 0),
      });
      return result;
    } finally {
      // The hourly clean-up removes what stays behind here.
      if (result !== "stored") await deps.remove(uploaded).catch((error) => reportError(error, "live-diagnostics.clean-up", { userId }));
    }
  }

  return { admit, submit };
}

/** Why the bundle isn't stored, or null. One file at a time, and none of them whole in memory. */
async function check(meta: DiagnosticsMeta, files: BundleFile[], isSecret: (text: string) => boolean): Promise<SubmitResult | null> {
  for (const field of ["note", "device", "app_version", "android"] as const) {
    if (isSecret(meta[field] ?? "")) return { ok: false, reason: "secret", file: field };
  }
  let total = 0;
  for (const { name, body } of files) {
    const scanned = await scanGzip(body, Math.min(MAX_FILE_TEXT_BYTES, MAX_TOTAL_TEXT_BYTES - total), isSecret);
    if (scanned.ok) {
      total += scanned.bytes;
      continue;
    }
    if (scanned.reason === "secret") return { ok: false, reason: "secret", file: name };
    if (scanned.reason === "too_large") return { ok: false, reason: "too_large" };
    return { ok: false, reason: "bad_request", error: `${name} is not gzip` };
  }
  return null;
}
