import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { guidSchema } from "@repo/schemas/ids";
import { getTwitchProfile } from "@repo/supabase/queries/users/user";
import { getWorkflowForEdit } from "@repo/supabase/queries/workflows/manage";
import { listShareStates } from "@repo/supabase/queries/workflows/shared";
import { allSteps, outlineOf } from "@repo/workflows/library/outline";
import { makeShared } from "@repo/workflows/library/shared-content";
import { ShareForm } from "@/components/workflows/library/share-form";
import { WorkflowSteps } from "@/components/workflows/library/workflow-steps";
import { tryAuthContext } from "@/lib/auth";
import { workflowLibraryLink } from "@/lib/constant";
import { checkWorkflow } from "@/lib/workflows/persist";
import { SHARE_STATUS_TEXT, shareStatus } from "@/lib/workflows/share-status";

export const metadata: Metadata = { title: "Share workflow" };

export default async function ShareWorkflowPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await tryAuthContext();
  if (!ctx) redirect("/login");
  const id = guidSchema.safeParse((await params).id);
  if (!id.success) notFound();

  const [workflow, states, profile] = await Promise.all([
    getWorkflowForEdit(ctx.supabase, ctx.user.id, id.data),
    listShareStates(ctx.supabase, ctx.user.id),
    getTwitchProfile(ctx.supabase),
  ]);
  if (!workflow || workflow.version === null) notFound();
  const { result, check } = await checkWorkflow(ctx, workflow.definition);
  const state = states.get(workflow.id);
  const status = shareStatus(state);

  const finished = result.definition !== null && check.issues.length === 0;
  const outline = finished && result.definition ? outlineOf(makeShared(result.definition)) : [];
  const leavesOut = allSteps(outline).some((step) => step.toFillIn.length > 0);
  const nothingNew = state && (state.pendingVersion ?? state.version) === workflow.version;

  return (
    <div className="w-full max-w-3xl space-y-8">
      <div className="space-y-1">
        <Link href="/dashboard/workflows" className="text-muted-foreground text-sm hover:underline">
          Workflows
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">Share {workflow.name}</h1>
        <p className="text-muted-foreground text-sm">
          Put it in the public library, so other streamers can use it too. We look at every workflow first. They get their own copy: what they change
          doesn&apos;t change yours.
        </p>
      </div>

      {status && (
        <div className="space-y-1 rounded-lg border p-4 text-sm">
          <p className="font-medium">{SHARE_STATUS_TEXT[status]}</p>
          {state?.reviewNote && <p className="[overflow-wrap:anywhere]">Why: {state.reviewNote}</p>}
          {status === "live_change_waiting" && <p className="text-muted-foreground">Until then the library keeps the version it has.</p>}
          {state?.slug && state.version !== null && (
            <Link href={`${workflowLibraryLink}/${state.slug}`} className="underline">
              See it in the library
            </Link>
          )}
        </div>
      )}

      <ShareForm
        workflowId={workflow.id}
        version={workflow.version}
        name={state?.name ?? workflow.name}
        description={state?.description ?? ""}
        showMaker={state?.showMaker ?? false}
        makerName={profile?.twitch_username ?? null}
        status={status}
        blocked={finished ? null : "Finish this workflow before you share it. Open it and look for the steps marked in red."}
      />

      {finished && (
        <section className="space-y-3">
          <div className="space-y-1">
            <h2 className="font-medium">What you share</h2>
            <p className="text-muted-foreground text-sm">
              Everyone can read all of this, your texts included.{" "}
              {leavesOut
                ? "Things that only exist on your account stay with you: whoever uses it picks their own."
                : "Nothing in it belongs only to your account."}
              {nothingNew && status !== "refused" && " It's the version you already sent."}
            </p>
          </div>
          <WorkflowSteps steps={outline} />
        </section>
      )}
    </div>
  );
}
