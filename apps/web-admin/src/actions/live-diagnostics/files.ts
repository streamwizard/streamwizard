"use server";

import { z } from "zod";
import { DIAGNOSTICS_FILE_NAME, DIAGNOSTICS_REF } from "@repo/schemas/live-diagnostics";
import { getLiveDiagnosticsByRef } from "@repo/supabase/queries/live/diagnostics";
import { liveDiagnosticsPath, signLiveDiagnosticsFile } from "@repo/supabase/queries/live/diagnostics-files";
import type { AdminAction } from "@/lib/admin-log/actions";
import { logged } from "@/lib/admin-log/logged";
import { BAD_INPUT, toDataError, type DataResult } from "@/lib/actions/action-error";
import { FORBIDDEN, tryAdminContext, type AdminContext } from "@/lib/auth/admin-context";
import { readBundleText } from "@/lib/live-diagnostics/view-text";

// One file of a Live diagnostics bundle: its text to view on the page, or a
// link to download it. The bucket is private; only these actions open it.

const LINK_SECONDS = 5 * 60;
const fileSchema = z.object({ ref: z.string().regex(DIAGNOSTICS_REF), name: z.string().regex(DIAGNOSTICS_FILE_NAME) });
type FileInput = z.infer<typeof fileSchema>;

/**
 * Runs `open` on the file's path in storage, with a row in the admin log. The
 * path comes from the bundle's own row, and only for a name in its file list, so
 * it never leads to another user's file.
 */
async function openFile(
  input: FileInput,
  action: AdminAction,
  fallback: string,
  open: (client: AdminContext["adminClient"], path: string, name: string) => Promise<DataResult<string>>,
): Promise<DataResult<string>> {
  const ctx = await tryAdminContext();
  if (!ctx) return { data: null, error: FORBIDDEN };
  const parsed = fileSchema.safeParse(input);
  if (!parsed.success) return { data: null, error: BAD_INPUT };
  const { ref, name } = parsed.data;
  try {
    const bundle = await getLiveDiagnosticsByRef(ctx.adminClient, ref);
    if (!bundle?.files.some((file) => file.name === name)) {
      return { data: null, error: "That file is gone. It may have expired." };
    }
    const path = liveDiagnosticsPath(bundle.user_id, ref, name);
    return await logged(ctx.userId, action, { userId: bundle.user_id, target: `${ref}/${name}` }, () =>
      open(ctx.adminClient, path, name),
    );
  } catch (error) {
    return toDataError(error, action, fallback);
  }
}

/** The file's text: at most its last 2 MiB, every line redacted again. */
export async function viewBundleFileAction(input: FileInput): Promise<DataResult<string>> {
  return openFile(input, "live-diagnostics.read-file", "Couldn't show that file. Try again.", async (client, path) => {
    const text = await readBundleText(client, path);
    return text === null ? { data: null, error: "That file is too large to show. Download it instead." } : { data: text, error: null };
  });
}

/** A link that downloads the file, as the phone sent it, for 5 minutes. */
export async function downloadBundleFileAction(input: FileInput): Promise<DataResult<string>> {
  return openFile(input, "live-diagnostics.download-file", "Couldn't make a download link. Try again.", async (client, path, name) => ({
    data: await signLiveDiagnosticsFile(client, path, name, LINK_SECONDS),
    error: null,
  }));
}
