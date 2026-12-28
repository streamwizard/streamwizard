"use client";

import Link from "next/link";
import { useState } from "react";
import { useActionTransition } from "@/hooks/use-action-transition";
import { toast } from "sonner";
import { Share2, Trash2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Card,
  Switch,
} from "@repo/ui";
import { savedAgo } from "@repo/ui/components/restore-changes-dialog";
import type { WorkflowListItem } from "@repo/supabase/queries/workflows/manage";
import { getStep } from "@repo/workflows/catalog/registry";
import { deleteWorkflow, setWorkflowEnabled } from "@/actions/workflows/manage";
import { requestOrFail } from "@/lib/actions/guard-request";
import { SHARE_STATUS_TEXT, type ShareStatus } from "@/lib/workflows/share-status";
import { StepIcon } from "@/components/workflows/step-icon";
import { stepSummary } from "@/components/workflows/step-summary";

/** "Ran 2 hours ago", or in red that it failed. The time is this browser's, so the server's can be a minute off. */
function LastRun({ run }: { run: WorkflowListItem["lastRun"] }) {
  if (!run) return <p className="text-muted-foreground text-xs">Hasn't run yet</p>;
  const failed = run.status === "failed";
  return (
    <p className={failed ? "text-xs text-red-600" : "text-muted-foreground text-xs"} suppressHydrationWarning>
      {failed ? "Failed" : run.status === "running" ? "Running since" : "Last ran"} {savedAgo(run.startedAt)}
      {failed && ". Open its History to see why."}
    </p>
  );
}

function WorkflowRow({ workflow, shareStatus }: { workflow: WorkflowListItem; shareStatus: ShareStatus | null }) {
  const [enabled, setEnabled] = useState(workflow.enabled);
  const [pending, startTransition] = useActionTransition();
  const [confirming, setConfirming] = useState(false);
  const trigger = workflow.triggerType ? getStep(workflow.triggerType) : undefined;

  function toggle(next: boolean) {
    setEnabled(next);
    startTransition(async () => {
      const { error } = await requestOrFail(
        () => setWorkflowEnabled(workflow.id, next),
        (error) => ({ success: false, error }),
        `Couldn't switch it ${next ? "on" : "off"}: StreamWizard didn't answer. Check your connection and try again.`,
      );
      if (error) {
        setEnabled(!next);
        toast.error(error);
      }
    });
  }

  function remove() {
    startTransition(async () => {
      const { error } = await requestOrFail(
        () => deleteWorkflow(workflow.id),
        (error) => ({ success: false, error }),
        "StreamWizard didn't answer. Refresh the page to see if it's gone before you try again.",
      );
      if (error) toast.error(error);
      else toast.success("Workflow deleted");
      setConfirming(false);
    });
  }

  return (
    <Card className="flex flex-row items-center gap-4 p-4">
      <div className="bg-muted flex h-10 w-10 shrink-0 items-center justify-center rounded-lg">
        <StepIcon name={trigger?.icon ?? ""} className="h-5 w-5" />
      </div>
      <Link href={`/dashboard/workflows/${workflow.id}`} className="min-w-0 flex-1">
        <p className="flex items-center gap-2 font-medium">
          <span className="truncate">{workflow.name}</span>
          {workflow.isReadyMade && <Badge variant="secondary" className="shrink-0">Ready-made command</Badge>}
        </p>
        <p className="text-muted-foreground truncate text-sm">{workflow.triggerType ? stepSummary(workflow.triggerType, workflow.triggerConfig) : "Pick what starts it"}</p>
        <LastRun run={workflow.lastRun} />
        {shareStatus && <p className="text-muted-foreground text-xs">{SHARE_STATUS_TEXT[shareStatus]}</p>}
        {workflow.offByPlan && !enabled && (
          <p className="text-sm text-amber-600" data-record="true">
            Switched off: your plan allows fewer workflows now. Switch another one off to use this one.
          </p>
        )}
      </Link>
      <Switch checked={enabled} disabled={pending} onCheckedChange={toggle} aria-label={`${workflow.name}, on or off`} />
      <Button variant="ghost" size="icon" asChild>
        <Link href={`/dashboard/workflows/${workflow.id}/share`} aria-label={`Share ${workflow.name}`}>
          <Share2 className="h-4 w-4" />
        </Link>
      </Button>
      <Button variant="ghost" size="icon" disabled={pending} onClick={() => setConfirming(true)} aria-label={`Delete ${workflow.name}`}>
        <Trash2 className="h-4 w-4" />
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {workflow.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              It stops right away, and its history goes with it.{shareStatus && shareStatus !== "refused" && " It also leaves the library. Copies others made keep working."}
              {workflow.isReadyMade && " Its command is off then, and you can switch it on again on the Commands page."} This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={remove}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

/** "My workflows": each row opens the builder and has its own on/off switch. */
export function WorkflowList({ workflows, sharing }: { workflows: WorkflowListItem[]; sharing: Record<string, ShareStatus | null> }) {
  return (
    <div className="space-y-2">
      {workflows.map((workflow) => (
        <WorkflowRow key={workflow.id} workflow={workflow} shareStatus={sharing[workflow.id] ?? null} />
      ))}
    </div>
  );
}
