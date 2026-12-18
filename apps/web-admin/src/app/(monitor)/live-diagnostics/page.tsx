import { redirect } from "next/navigation";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listLiveDiagnostics } from "@repo/supabase/queries/live/diagnostics";
import { DiagnosticsView } from "@/components/live-diagnostics/diagnostics-view";
import { normalizeDiagnosticsRef } from "@/lib/live-diagnostics/ref";

export const dynamic = "force-dynamic";

/** The newest bundles when nobody searches; one ref is at most one bundle. */
const LIST_SIZE = 50;

export default async function LiveDiagnosticsPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const search = (await searchParams).q?.trim() || undefined;
  const ref = search ? normalizeDiagnosticsRef(search) : null;
  const rows = search && !ref ? [] : await listLiveDiagnostics(supabaseAdmin, ref, LIST_SIZE);
  // A search finds one bundle at most: go straight to it.
  if (ref && rows.length === 1) redirect(`/live-diagnostics/${ref}`);
  return <DiagnosticsView rows={rows} search={search} invalidSearch={!!search && !ref} />;
}
