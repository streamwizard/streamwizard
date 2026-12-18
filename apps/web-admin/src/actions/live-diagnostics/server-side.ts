"use server";

import { z } from "zod";
import { getLiveDiagnosticsByRef } from "@repo/supabase/queries/live/diagnostics";
import { BAD_INPUT, toDataError, type DataResult } from "@/lib/actions/action-error";
import { FORBIDDEN, tryAdminContext, type AdminContext } from "@/lib/auth/admin-context";
import { env } from "@/lib/env";
import { fetchObsLog, OBS_LOG_NAME } from "@/lib/live-diagnostics/obs-logs";
import { loadServerLogs, type BundleTimes, type ServerLogsData } from "@/lib/live-diagnostics/server-side";
import { tailText } from "@/lib/live-diagnostics/view-text";

// The server logs of one Live diagnostics bundle (SWIRL-498, SWIRL-506):
// Loki lines and the Cloud OBS log list, loaded when staff open the Server
// logs tab, and one Cloud OBS log of its user. Admin only; the user and
// instance always come from the bundle, never from the browser.

const REF = z.string().regex(/^SWD-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
const GONE = "That bundle is gone. It may have expired.";

const bundleSchema = z.object({
  user_id: z.guid(),
  created_at: z.string(),
  files: z.array(z.object({ from_ms: z.number().nullish(), to_ms: z.number().nullish() })),
});

async function bundleTimes(ctx: AdminContext, ref: string): Promise<BundleTimes | null> {
  const { data, error } = await getLiveDiagnosticsByRef(ctx.adminClient, ref);
  if (error) throw error;
  const parsed = bundleSchema.safeParse(data);
  if (!parsed.success) return null;
  const { user_id, created_at, files } = parsed.data;
  return { user_id, created_at, files: files.map((f) => ({ from_ms: f.from_ms ?? null, to_ms: f.to_ms ?? null })) };
}

export async function getServerLogsAction(ref: string): Promise<DataResult<ServerLogsData>> {
  const ctx = await tryAdminContext();
  if (!ctx) return { data: null, error: FORBIDDEN };
  const parsed = REF.safeParse(ref);
  if (!parsed.success) return { data: null, error: BAD_INPUT };
  try {
    const bundle = await bundleTimes(ctx, parsed.data);
    if (!bundle) return { data: null, error: GONE };
    return { data: await loadServerLogs(ctx, bundle, env.LOKI_URL), error: null };
  } catch (error) {
    return toDataError(error, "live-diagnostics: server logs", "Couldn't load the server logs. Try again.");
  }
}

const logSchema = z.object({ ref: REF, name: z.string().regex(OBS_LOG_NAME) });

/** One OBS log of the bundle's user, redacted, as text for a download. */
export async function downloadObsLogAction(input: { ref: string; name: string }): Promise<DataResult<string>> {
  const ctx = await tryAdminContext();
  if (!ctx) return { data: null, error: FORBIDDEN };
  const parsed = logSchema.safeParse(input);
  if (!parsed.success) return { data: null, error: BAD_INPUT };
  try {
    const bundle = await bundleTimes(ctx, parsed.data.ref);
    if (!bundle) return { data: null, error: GONE };
    const text = await fetchObsLog(ctx, bundle.user_id, parsed.data.name);
    return text === null ? { data: null, error: "That log is gone from the node." } : { data: text, error: null };
  } catch (error) {
    return toDataError(error, "live-diagnostics: obs log", "Couldn't get that log from the node. Try again.");
  }
}

/** The same log to view on the page: at most the last 2 MiB of what the node sent (it cuts at 10 MiB). */
export async function viewObsLogAction(input: { ref: string; name: string }): Promise<DataResult<string>> {
  const res = await downloadObsLogAction(input);
  return res.data === null ? res : { data: tailText(new TextEncoder().encode(res.data), undefined, "fetched"), error: null };
}
