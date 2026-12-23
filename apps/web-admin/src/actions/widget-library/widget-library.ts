"use server";

import { guidSchema } from "@repo/schemas/ids";
import { reportError } from "@repo/sentry";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  countPendingLibraryEntries,
  selectPendingLibraryEntries,
  approveLibraryEntry as approveEntry,
  deleteLibraryEntry,
} from "@repo/supabase/queries/overlays/widgets";
import { BAD_INPUT, toActionError, toDataError, type ActionResult } from "@/lib/actions/action-error";
import { logged } from "@/lib/admin-log/logged";
import { FORBIDDEN, tryAdminContext } from "@/lib/auth/admin-context";

const WIDGET_LIBRARY_PATH = "/widget-library";
const GONE = "That widget is gone. Reload the page.";
const CHANGED = "That submission changed after this page loaded, or someone already decided. Reload and review it again.";

const approveSchema = z.object({
  entryId: guidSchema,
  /** The entry's `review_hash` from the page the admin decided on: SHA-256 as hex. */
  reviewHash: z.string().regex(/^[0-9a-f]{64}$/),
});

const pendingPageSchema = z.object({ page: z.number().int().min(1).max(100_000) });

/** One page of the submissions waiting for review, and how many wait in all. */
export async function getPendingLibraryEntries(input: z.input<typeof pendingPageSchema>) {
  const ctx = await tryAdminContext();
  if (!ctx) return { data: null, error: FORBIDDEN };
  const parsed = pendingPageSchema.safeParse(input);
  if (!parsed.success) return { data: null, error: BAD_INPUT };

  const failed = "Couldn't load the pending widgets. Try again?";
  try {
    const [entries, waiting] = await Promise.all([
      selectPendingLibraryEntries(ctx.adminClient, parsed.data.page),
      countPendingLibraryEntries(ctx.adminClient),
    ]);
    const error = entries.error ?? waiting.error;
    if (error) throw error;
    return { data: { entries: entries.data ?? [], waiting: waiting.count ?? 0 }, error: null };
  } catch (error) {
    return toDataError(error, "widget-library.list", failed);
  }
}

/**
 * Approves what the admin was shown. `reviewHash` names the title, description,
 * tags and code on their screen; a submission that was sent in again since
 * stays pending, and the page reloads with what is there now.
 */
export async function approveLibraryEntry(input: z.input<typeof approveSchema>): Promise<ActionResult> {
  const ctx = await tryAdminContext();
  if (!ctx) return { error: FORBIDDEN };
  const parsed = approveSchema.safeParse(input);
  if (!parsed.success) return { error: BAD_INPUT };
  const { entryId, reviewHash } = parsed.data;

  const failed = "Couldn't approve that widget. Try again?";
  try {
    return await logged(ctx.userId, "widget-library.approve", { target: entryId }, async () => {
      const { data: approved, error } = await approveEntry(ctx.adminClient, entryId, reviewHash);
      // Also after a refusal: what is on the screen isn't true anymore.
      revalidatePath(WIDGET_LIBRARY_PATH);
      if (error) {
        reportError(error, "widget-library.approve", { entryId });
        return { error: failed };
      }
      return { error: approved ? null : CHANGED };
    });
  } catch (error) {
    return toActionError(error, "widget-library.approve", failed, { entryId });
  }
}

export async function rejectLibraryEntry(entryId: string): Promise<ActionResult> {
  const ctx = await tryAdminContext();
  if (!ctx) return { error: FORBIDDEN };
  const id = guidSchema.safeParse(entryId);
  if (!id.success) return { error: GONE };

  const failed = "Couldn't reject that widget. Try again?";
  try {
    const { error } = await logged(ctx.userId, "widget-library.reject", { target: id.data }, () => deleteLibraryEntry(ctx.adminClient, id.data));
    revalidatePath(WIDGET_LIBRARY_PATH);
    if (error) reportError(error, "widget-library.reject", { entryId: id.data });
    return { error: error ? failed : null };
  } catch (error) {
    return toActionError(error, "widget-library.reject", failed, { entryId: id.data });
  }
}
