"use server";

import { z } from "zod";
import {
  getLiveDiagnosticsByRef,
  LIVE_DIAGNOSTICS_BUCKET,
  liveDiagnosticsPath,
} from "@repo/supabase/queries/live/diagnostics";
import { BAD_INPUT, toDataError, type DataResult } from "@/lib/actions/action-error";
import { requireAdminContext } from "@/lib/auth/admin-context";

// A 5-minute signed link to one file of a Live diagnostics bundle. The
// bucket is private; only this action, behind the admin check, opens it.

const SIGNED_URL_SECONDS = 5 * 60;
const schema = z.object({ ref: z.string().regex(/^SWD-[0-9A-Z]{4}-[0-9A-Z]{4}$/), name: z.string().min(1).max(100) });

export async function getDiagnosticsDownloadUrl(input: { ref: string; name: string }): Promise<DataResult<string>> {
  try {
    const { adminClient } = await requireAdminContext();
    const parsed = schema.safeParse(input);
    if (!parsed.success) return { data: null, error: BAD_INPUT };
    const { ref, name } = parsed.data;

    const { data: bundle, error } = await getLiveDiagnosticsByRef(adminClient, ref);
    if (error) throw error;
    // Only a file the bundle lists: the name can't walk to another path.
    const files = Array.isArray(bundle?.files) ? (bundle.files as { name?: unknown }[]) : [];
    if (!bundle || !files.some((f) => f.name === name)) return { data: null, error: "That file is gone. It may have expired." };

    const { data, error: signError } = await adminClient.storage
      .from(LIVE_DIAGNOSTICS_BUCKET)
      .createSignedUrl(liveDiagnosticsPath(bundle.user_id, ref, name), SIGNED_URL_SECONDS, { download: name });
    if (signError || !data) throw signError ?? new Error("no signed URL");
    return { data: data.signedUrl, error: null };
  } catch (error) {
    return toDataError(error, "live-diagnostics: download", "Couldn't make a download link. Try again.");
  }
}
