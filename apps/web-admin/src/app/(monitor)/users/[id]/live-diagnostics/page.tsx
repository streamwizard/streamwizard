import { FileArchive } from "lucide-react";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listLiveDiagnostics } from "@repo/supabase/queries/live/diagnostics";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@repo/ui/components/ui/empty";
import { DiagnosticsTable } from "@/components/live-diagnostics/diagnostics-view";
import { loadAdminUser } from "@/lib/users/users";

export const dynamic = "force-dynamic";

/** Bundles are kept 30 days and sends are rate limited, so 50 covers them all. */
const LIST_SIZE = 50;

export default async function UserLiveDiagnosticsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await loadAdminUser(id);
  const rows = await listLiveDiagnostics(supabaseAdmin, null, LIST_SIZE, user.id);

  if (!rows.length) {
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
