import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { TriangleAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@repo/ui/components/ui/alert";
import { BundleDetails, BundleHeader } from "@/components/live-diagnostics/bundle-details";
import { ActionError } from "@/lib/actions/action-error";
import { requireAdminContext } from "@/lib/auth/admin-context";
import { openBundle } from "@/lib/live-diagnostics/open-bundle";
import { normalizeDiagnosticsRef } from "@/lib/live-diagnostics/ref";
import { PageCrumb } from "@/lib/nav/crumbs";

export const metadata: Metadata = { title: "Live diagnostics" };
export const dynamic = "force-dynamic";

export default async function LiveDiagnosticsBundlePage({ params }: { params: Promise<{ ref: string }> }) {
  const typed = (await params).ref;
  const ref = normalizeDiagnosticsRef(typed);
  if (!ref) notFound();
  if (ref !== typed) redirect(`/live-diagnostics/${ref}`);

  const ctx = await requireAdminContext();
  const row = await openBundle(ctx, ref).catch((error: unknown) => {
    if (error instanceof ActionError) return error;
    throw error;
  });
  if (!row) notFound();

  return (
    <div className="flex flex-col gap-6">
      <PageCrumb label={ref} href={`/live-diagnostics/${ref}`} />
      {row instanceof ActionError ? (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden />
          <AlertTitle>This bundle didn&apos;t open</AlertTitle>
          <AlertDescription>{row.message}</AlertDescription>
        </Alert>
      ) : (
        <>
          <BundleHeader row={row} />
          <BundleDetails ctx={ctx} row={row} />
        </>
      )}
    </div>
  );
}
