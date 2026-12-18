"use server";

import { z } from "zod";
import { redactLine } from "@repo/schemas/redact";
import {
  getLiveDiagnosticsByRef,
  LIVE_DIAGNOSTICS_BUCKET,
  liveDiagnosticsPath,
} from "@repo/supabase/queries/live/diagnostics";
import { BAD_INPUT, toDataError, type DataResult } from "@/lib/actions/action-error";
import { FORBIDDEN, requireAdminContext, tryAdminContext, type AdminContext } from "@/lib/auth/admin-context";
import { MAX_OBS_LINE } from "@/lib/live-diagnostics/obs-logs";
import { gunzipTail, tailText } from "@/lib/live-diagnostics/view-text";

// One file of a Live diagnostics bundle: a 5-minute signed link to download
// it, or its text to view on the page. The bucket is private; only these
// actions, behind the admin check, open it.

const SIGNED_URL_SECONDS = 5 * 60;
const REF = z.string().regex(/^SWD-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
const schema = z.object({ ref: REF, name: z.string().min(1).max(100) });
/** The names the upload accepts (rest-api bundle.ts FILE_NAME). */
const viewSchema = z.object({ ref: REF, name: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,80}\.(txt|jsonl)\.gz$/) });
const GONE = "That file is gone. It may have expired.";

/** The storage path of `name` when the bundle lists it (so the name can't walk to another path), else null. */
async function listedFilePath(ctx: AdminContext, ref: string, name: string): Promise<string | null> {
  const { data: bundle, error } = await getLiveDiagnosticsByRef(ctx.adminClient, ref);
  if (error) throw error;
  const files = Array.isArray(bundle?.files) ? (bundle.files as { name?: unknown }[]) : [];
  return bundle && files.some((f) => f.name === name) ? liveDiagnosticsPath(bundle.user_id, ref, name) : null;
}

export async function getDiagnosticsDownloadUrl(input: { ref: string; name: string }): Promise<DataResult<string>> {
  try {
    const ctx = await requireAdminContext();
    const parsed = schema.safeParse(input);
    if (!parsed.success) return { data: null, error: BAD_INPUT };
    const { ref, name } = parsed.data;

    const path = await listedFilePath(ctx, ref, name);
    if (!path) return { data: null, error: GONE };

    const { data, error: signError } = await ctx.adminClient.storage
      .from(LIVE_DIAGNOSTICS_BUCKET)
      .createSignedUrl(path, SIGNED_URL_SECONDS, { download: name });
    if (signError || !data) throw signError ?? new Error("no signed URL");
    return { data: data.signedUrl, error: null };
  } catch (error) {
    return toDataError(error, "live-diagnostics: download", "Couldn't make a download link. Try again.");
  }
}

/** The file's text, inflated with a cap, at most its last 2 MiB, every line redacted again. */
export async function viewBundleFileAction(input: { ref: string; name: string }): Promise<DataResult<string>> {
  const ctx = await tryAdminContext();
  if (!ctx) return { data: null, error: FORBIDDEN };
  const parsed = viewSchema.safeParse(input);
  if (!parsed.success) return { data: null, error: BAD_INPUT };
  try {
    const path = await listedFilePath(ctx, parsed.data.ref, parsed.data.name);
    if (!path) return { data: null, error: GONE };

    const { data: blob, error } = await ctx.adminClient.storage.from(LIVE_DIAGNOSTICS_BUCKET).download(path);
    if (error || !blob) throw error ?? new Error("no file");
    const inflated = await gunzipTail(blob);
    if (!inflated) return { data: null, error: "That file is too large to show. Download it instead." };
    // The phone redacted it and the upload check refused secrets; this is defence in depth.
    const text = tailText(inflated.tail, inflated.total)
      .split("\n")
      .map((line) => redactLine(line, MAX_OBS_LINE))
      .join("\n");
    return { data: text, error: null };
  } catch (error) {
    return toDataError(error, "live-diagnostics: view", "Couldn't show that file. Try again.");
  }
}
