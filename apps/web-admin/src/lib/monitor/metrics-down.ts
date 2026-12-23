import { NextResponse } from "next/server";

/**
 * The answer of a metrics route that couldn't read its source: the page keeps
 * the numbers it has and says they aren't up to date (hooks/use-poll.ts). An
 * empty answer would read as "nothing happened". Warn, not report: alert-worker
 * watches the sources themselves.
 */
export function metricsDown(label: string, error: unknown) {
  console.warn(`[${label}]`, error);
  return NextResponse.json({ error: "Couldn't read these metrics." }, { status: 503 });
}
