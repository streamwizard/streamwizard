import type { Metadata } from "next";
import { FileArchive } from "lucide-react";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listLiveDiagnostics } from "@repo/supabase/queries/live/diagnostics";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@repo/ui/components/ui/empty";
import { DiagnosticsTable } from "@/components/live-diagnostics/diagnostics-view";
import { loadAdminUser } from "@/lib/users/users";

export const metadata: Metadata = { title: "Live diagnostics" };
export const dynamic = "force-dynamic";

/** Bundles are kept 30 days and a user can send 10 a day, far more than anyone does. */
const LIST_SIZE = 50;

export default async function UserLiveDiagnosticsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await loadAdminUser(id);
  const rows = await listLiveDiagnostics(supabaseAdmin, { userId: user.id }, LIST_SIZE);

  if (rows.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FileArchive />
          </EmptyMedia>
          <EmptyTitle>No diagnostics</EmptyTitle>
          <EmptyDescription>Nothing sent from the StreamWizard Live app in the last 30 days.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return <DiagnosticsTable rows={rows} showUser={false} />;
}
