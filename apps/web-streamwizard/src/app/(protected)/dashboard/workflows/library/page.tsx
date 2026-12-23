import type { Metadata } from "next";
import Link from "next/link";
import { LibraryCards } from "@/components/workflows/library/library-cards";
import { getPageAuthContext } from "@/lib/auth";
import { loadLibrary } from "@/lib/workflows/library";

export const metadata: Metadata = { title: "Workflow library" };

export default async function WorkflowLibraryPage() {
  await getPageAuthContext();
  const workflows = await loadLibrary();

  return (
    <div className="w-full max-w-3xl space-y-8">
      <div className="space-y-1">
        <Link href="/dashboard/workflows" className="text-muted-foreground text-sm hover:underline">
          Workflows
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">Workflow library</h1>
        <p className="text-muted-foreground text-sm">Workflows other streamers made and shared. Pick one, fill in your own things, switch it on.</p>
      </div>
      {workflows.length > 0 ? (
        <LibraryCards workflows={workflows} basePath="/dashboard/workflows/library" />
      ) : (
        <p className="text-muted-foreground rounded-lg border border-dashed p-6 text-sm">
          Nothing in here yet. Made something good? Share it from your list of workflows and be the first.
        </p>
      )}
    </div>
  );
}
