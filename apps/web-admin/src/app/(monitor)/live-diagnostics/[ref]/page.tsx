import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listLiveDiagnostics } from "@repo/supabase/queries/live/diagnostics";
import { Spinner } from "@repo/ui/components/ui/spinner";
import { BundleDetails, BundleHeader } from "@/components/live-diagnostics/bundle-details";
import { normalizeDiagnosticsRef } from "@/lib/live-diagnostics/ref";
import { PageCrumb } from "@/lib/nav/crumbs";

export const dynamic = "force-dynamic";

export default async function LiveDiagnosticsBundlePage({ params }: { params: Promise<{ ref: string }> }) {
  const raw = (await params).ref;
  const ref = normalizeDiagnosticsRef(raw);
  if (!ref) notFound();
  if (ref !== raw) redirect(`/live-diagnostics/${ref}`);
  const [row] = await listLiveDiagnostics(supabaseAdmin, ref, 1);
  if (!row) notFound();

  return (
    <div className="flex flex-col gap-6">
      <PageCrumb label={ref} href={`/live-diagnostics/${ref}`} />
      <BundleHeader row={row} />
      <Suspense
        fallback={
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner /> Loading what the phone and the servers stored
          </div>
        }
      >
        <BundleDetails row={row} />
      </Suspense>
    </div>
  );
}
