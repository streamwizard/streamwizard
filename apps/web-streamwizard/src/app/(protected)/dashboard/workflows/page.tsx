import type { Metadata } from "next";
import Link from "next/link";
import { Button } from "@repo/ui";
import { listWorkflows } from "@repo/supabase/queries/workflows/manage";
import { listShareStates } from "@repo/supabase/queries/workflows/shared";
import { getPageAuthContext } from "@/lib/auth";
import { loadStepProducts, loadWorkflowLimits } from "@/lib/workflows/limits";
import { type ShareStatus, shareStatus } from "@/lib/workflows/share-status";
import { NewWorkflowGallery } from "@/components/workflows/list/new-workflow-gallery";
import { WorkflowList } from "@/components/workflows/list/workflow-list";

export const metadata: Metadata = { title: "Workflows" };

export default async function WorkflowsPage() {
  const ctx = await getPageAuthContext();

  const [workflows, limits, products, shares] = await Promise.all([
    listWorkflows(ctx.supabase, ctx.user.id),
    loadWorkflowLimits(ctx.user.id),
    loadStepProducts(ctx.user.id),
    listShareStates(ctx.supabase, ctx.user.id),
  ]);
  const sharing: Record<string, ShareStatus | null> = Object.fromEntries([...shares].map(([id, state]) => [id, shareStatus(state)]));
  const count = workflows.filter(({ isReadyMade }) => !isReadyMade).length;
  const atLimit = count >= limits.max_workflows;

  return (
    <div className="w-full max-w-3xl space-y-8">
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-semibold tracking-tight">Workflows</h1>
          <Button asChild variant="outline" size="sm">
            <Link href="/dashboard/workflows/values">Saved values</Link>
          </Button>
        </div>
        <p className="text-muted-foreground text-sm">
          Let StreamWizard react for you: thank a raider, celebrate a big cheer, answer a chat command. Pick a recipe, check
          it over, switch it on.
        </p>
      </div>

      {workflows.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-baseline justify-between">
            <h2 className="font-medium">Your workflows</h2>
            <span className="text-muted-foreground text-sm">
              {count} of {limits.max_workflows}
              {count < workflows.length && ", without your ready-made commands"}
            </span>
          </div>
          <WorkflowList workflows={workflows} sharing={sharing} />
        </section>
      )}

      <section className="space-y-3">
        <div className="flex items-baseline justify-between gap-4">
          <h2 className="font-medium">New workflow</h2>
          <Link href="/dashboard/workflows/library" className="text-sm underline">
            See what other streamers made
          </Link>
        </div>
        {atLimit && (
          <p className="text-muted-foreground text-sm">
            You're using all {limits.max_workflows} of your workflows. Delete one to make room for a new one.
          </p>
        )}
        <NewWorkflowGallery atLimit={atLimit} products={products} />
      </section>
    </div>
  );
}
