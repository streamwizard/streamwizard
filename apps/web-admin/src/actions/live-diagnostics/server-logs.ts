"use server";

import { z } from "zod";
import { DIAGNOSTICS_REF } from "@repo/schemas/live-diagnostics";
import { getLiveDiagnosticsByRef, type LiveDiagnosticsBundle } from "@repo/supabase/queries/live/diagnostics";
import type { AdminAction } from "@/lib/admin-log/actions";
import { logged } from "@/lib/admin-log/logged";
import { BAD_INPUT, toDataError, type DataResult } from "@/lib/actions/action-error";
import { FORBIDDEN, tryAdminContext, type AdminContext } from "@/lib/auth/admin-context";
import { env } from "@/lib/env";
import { fetchObsLog, OBS_LOG_NAME } from "@/lib/live-diagnostics/obs-logs";
import { loadServerLogs, type ServerLogsData } from "@/lib/live-diagnostics/server-side";
import { tailText } from "@/lib/live-diagnostics/view-text";

// The server logs of one Live diagnostics bundle: the Loki lines and the list of
// Cloud OBS logs, loaded when staff open the Server logs tab, and one Cloud OBS
// log of its user. The user and instance always come from the bundle, never from
// the browser.

const refSchema = z.string().regex(DIAGNOSTICS_REF);
const logSchema = z.object({ ref: refSchema, name: z.string().regex(OBS_LOG_NAME) });
type LogInput = z.infer<typeof logSchema>;

/** Runs `read` for the bundle with this ref, with a row in the admin log. */
async function readForBundle<T>(
  ctx: AdminContext,
  { ref, target = ref }: { ref: string; target?: string },
  action: AdminAction,
  fallback: string,
  read: (bundle: LiveDiagnosticsBundle) => Promise<DataResult<T>>,
): Promise<DataResult<T>> {
  try {
    const bundle = await getLiveDiagnosticsByRef(ctx.adminClient, ref);
    if (!bundle) return { data: null, error: "That bundle is gone. It may have expired." };
    return await logged(ctx.userId, action, { userId: bundle.user_id, target }, () => read(bundle));
  } catch (error) {
    return toDataError(error, action, fallback);
  }
}

export async function getServerLogsAction(ref: string): Promise<DataResult<ServerLogsData>> {
  const ctx = await tryAdminContext();
  if (!ctx) return { data: null, error: FORBIDDEN };
  const parsed = refSchema.safeParse(ref);
  if (!parsed.success) return { data: null, error: BAD_INPUT };
  return readForBundle(
    ctx,
    { ref: parsed.data },
    "live-diagnostics.read-server-logs",
    "Couldn't load the server logs. Try again.",
    async (bundle) => ({ data: await loadServerLogs(ctx, bundle, env.LOKI_URL), error: null }),
  );
}

async function openObsLog(input: LogInput, action: AdminAction): Promise<DataResult<string>> {
  const ctx = await tryAdminContext();
  if (!ctx) return { data: null, error: FORBIDDEN };
  const parsed = logSchema.safeParse(input);
  if (!parsed.success) return { data: null, error: BAD_INPUT };
  const { ref, name } = parsed.data;
  // The admin log's ids have no spaces, OBS's file names do.
  const target = `${ref}/${name.replaceAll(" ", "_")}`;
  return readForBundle(ctx, { ref, target }, action, "Couldn't get that log from the node. Try again.", async (bundle) => {
    const text = await fetchObsLog(ctx, bundle.user_id, name);
    return text === null ? { data: null, error: "That log is gone from the node." } : { data: text, error: null };
  });
}

/** One OBS log of the bundle's user, redacted, as text for a download. */
export async function downloadObsLogAction(input: LogInput): Promise<DataResult<string>> {
  return openObsLog(input, "live-diagnostics.download-obs-log");
}

/** The same log to view on the page: at most the last 2 MiB of what the node sent (it cuts at 10 MiB). */
export async function viewObsLogAction(input: LogInput): Promise<DataResult<string>> {
  const log = await openObsLog(input, "live-diagnostics.read-obs-log");
  return log.data === null ? log : { data: tailText(new TextEncoder().encode(log.data), undefined, "fetched"), error: null };
}
