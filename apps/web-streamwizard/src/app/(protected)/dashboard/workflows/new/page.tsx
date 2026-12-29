import { countWorkflows } from "@repo/supabase/queries/workflows/manage";
import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { TriggerPicker } from "@/components/workflows/list/trigger-picker";
import { getPageAuthContext } from "@/lib/auth";
import { loadStepProducts, loadWorkflowLimits } from "@/lib/workflows/limits";

export const metadata: Metadata = { title: "New workflow" };

export default async function NewWorkflowPage() {
  const ctx = await getPageAuthContext();
  const [count, limits, products] = await Promise.all([
    countWorkflows(ctx.supabase, ctx.user.id),
    loadWorkflowLimits(ctx.user.id),
    loadStepProducts(ctx.user.id),
  ]);
  // The overview says why there is no room for another one.
  if (count >= limits.max_workflows) redirect("/dashboard/workflows");

  return (
    <div className="mx-auto w-full max-w-7xl space-y-8">
      <div className="space-y-1">
        <Link href="/dashboard/workflows" className="text-muted-foreground inline-flex items-center gap-1.5 text-sm hover:underline">
          <ArrowLeft className="size-4" aria-hidden />
          Workflows
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">What should start it?</h1>
        <p className="text-muted-foreground text-sm">Pick one and add your steps after it. You can change this later.</p>
      </div>
      <TriggerPicker plan={{ allowedStepTypes: limits.allowed_step_types, products }} />
    </div>
  );
}
