import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { countWorkflows } from "@repo/supabase/queries/workflows/manage";
import { CopyWorkflowButton } from "@/components/workflows/library/copy-workflow-button";
import { LibraryFacts } from "@/components/workflows/library/library-cards";
import { WorkflowSteps } from "@/components/workflows/library/workflow-steps";
import { tryAuthContext } from "@/lib/auth";
import { loadLibraryPage } from "@/lib/workflows/library";
import { loadWorkflowLimits } from "@/lib/workflows/limits";
import { sharedSlugSchema } from "@/schemas/workflows";

export const metadata: Metadata = { title: "Workflow library" };

export default async function SharedWorkflowPage({ params }: { params: Promise<{ slug: string }> }) {
  const ctx = await tryAuthContext();
  if (!ctx) redirect("/login");
  const slug = sharedSlugSchema.safeParse((await params).slug);
  if (!slug.success) notFound();

  const [workflow, count, limits] = await Promise.all([loadLibraryPage(slug.data), countWorkflows(ctx.supabase, ctx.user.id), loadWorkflowLimits(ctx.user.id)]);
  if (!workflow) notFound();
  const atLimit = count >= limits.max_workflows;

  return (
    <div className="w-full max-w-3xl space-y-8">
      <div className="space-y-2">
        <Link href="/dashboard/workflows/library" className="text-muted-foreground text-sm hover:underline">
          Workflow library
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight [overflow-wrap:anywhere]">{workflow.name}</h1>
        <p className="whitespace-pre-line [overflow-wrap:anywhere]">{workflow.description}</p>
        <LibraryFacts workflow={workflow} />
      </div>
      <div className="space-y-2">
        <CopyWorkflowButton slug={workflow.slug} atLimit={atLimit} />
        <p className="text-muted-foreground text-sm">
          {atLimit
            ? `You're using all ${limits.max_workflows} of your workflows. Delete one to make room for this one.`
            : "You get your own copy, switched off. Look it over, change what you like, then switch it on."}
        </p>
      </div>
      <section className="space-y-3">
        <h2 className="font-medium">What it does, step by step</h2>
        <WorkflowSteps steps={workflow.outline} />
      </section>
    </div>
  );
}
