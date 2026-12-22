import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { listWorkflows } from "@repo/supabase/queries/workflows/manage";
import { tryAuthContext } from "@/lib/auth";
import { loadStepProducts, loadWorkflowLimits } from "@/lib/workflows/limits";
import { NewWorkflowGallery } from "@/components/workflows/list/new-workflow-gallery";
import { WorkflowList } from "@/components/workflows/list/workflow-list";

export const metadata: Metadata = { title: "Workflows" };

export default async function WorkflowsPage() {
  const ctx = await tryAuthContext();
  if (!ctx) redirect("/login");

  const [workflows, limits, products] = await Promise.all([
    listWorkflows(ctx.supabase, ctx.user.id),
    loadWorkflowLimits(ctx.user.id),
    loadStepProducts(ctx.user.id),
  ]);
  const atLimit = workflows.length >= limits.max_workflows;

  return (
    <div className="w-full max-w-3xl space-y-8">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Workflows</h1>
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
              {workflows.length} of {limits.max_workflows}
            </span>
          </div>
          <WorkflowList workflows={workflows} />
        </section>
      )}

      <section className="space-y-3">
        <h2 className="font-medium">New workflow</h2>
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
