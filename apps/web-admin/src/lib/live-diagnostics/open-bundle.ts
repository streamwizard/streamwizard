import { listLiveDiagnostics, type LiveDiagnosticsListRow } from "@repo/supabase/queries/live/diagnostics";
import { logged } from "@/lib/admin-log/logged";
import type { AdminContext } from "@/lib/auth/admin-context";

/**
 * A bundle for its page, once the admin log says who opened it, or null when
 * there is none. Throws an ActionError when it can't be logged.
 */
export async function openBundle(ctx: AdminContext, ref: string): Promise<LiveDiagnosticsListRow | null> {
  const [row] = await listLiveDiagnostics(ctx.adminClient, { ref }, 1);
  if (!row) return null;
  return logged(ctx.userId, "live-diagnostics.open", { userId: row.user_id, target: ref }, async () => row);
}
