import type { Env } from "./types";

// Anything that fails on every pass would otherwise send thousands of
// identical events a day — ALERT-WORKER-1 burned the whole Sentry error quota
// that way. Report a source's failure when its message changes, then at most
// hourly.
const ERROR_REPORT_INTERVAL_MS = 60 * 60_000;
const lastErrorReport = new Map<string, { message: string; at: number }>();

/** `source` is what failed: a rule id, or a notification channel. */
export function shouldReportError(alertEnv: Env, source: string, err: unknown, now: number): boolean {
  const key = `${alertEnv} ${source}`;
  const message = err instanceof Error ? err.message : String(err);
  const last = lastErrorReport.get(key);
  if (last && last.message === message && now - last.at < ERROR_REPORT_INTERVAL_MS) return false;
  lastErrorReport.set(key, { message, at: now });
  return true;
}
