"use client";

import Link from "next/link";
import { useOptimistic, useState } from "react";
import { useActionTransition } from "@/hooks/use-action-transition";
import { toast } from "sonner";
import { EllipsisVertical, Pencil, Share2, Trash2, TriangleAlert } from "lucide-react";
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
  Card,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Switch,
} from "@repo/ui";
import { savedAgo } from "@repo/ui/components/restore-changes-dialog";
import type { WorkflowListItem } from "@repo/supabase/queries/workflows/manage";
import { commandUsed } from "@repo/workflows/catalog/command";
import { getStep } from "@repo/workflows/catalog/registry";
import { deleteWorkflow, setWorkflowEnabled } from "@/actions/workflows/manage";
import { requestOrFail } from "@/lib/actions/guard-request";
import { SHARE_STATUS_TEXT, type ShareStatus } from "@/lib/workflows/share-status";
import { stepSummary } from "@/components/workflows/step-summary";
import { StepTile } from "@/components/shared/workflows/step-tile";

/** "Last ran 2 hours ago", and where it stands in the library. The time is this browser's, so the server's can be a minute off. */
function Facts({ run, shareStatus }: { run: WorkflowListItem["lastRun"]; shareStatus: ShareStatus | null }) {
  const facts = [
    run === null && "Hasn't run yet",
    run && run.status !== "failed" && `${run.status === "running" ? "Running since" : "Last ran"} ${savedAgo(run.startedAt)}`,
    shareStatus && SHARE_STATUS_TEXT[shareStatus],
  ].filter(Boolean);
  if (facts.length === 0) return null;
  return (
    <p className="text-muted-foreground text-xs" suppressHydrationWarning>
      {facts.join(" · ")}
    </p>
  );
}

function WorkflowRow({ workflow, shareStatus }: { workflow: WorkflowListItem; shareStatus: ShareStatus | null }) {
  const [enabled, setEnabled] = useOptimistic(workflow.enabled);
  const [pending, startTransition] = useActionTransition();
  const [confirming, setConfirming] = useState(false);
  const trigger = workflow.triggerType ? getStep(workflow.triggerType) : undefined;

  function toggle(next: boolean) {
    startTransition(async () => {
      setEnabled(next);
      const { error } = await requestOrFail(
        () => setWorkflowEnabled(workflow.id, next),
        (error) => ({ success: false, error }),
        `Couldn't switch it ${next ? "on" : "off"}: StreamWizard didn't answer. Check your connection and try again.`,
      );
      if (error) toast.error(error);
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
    <li className="hover:bg-accent/50 relative flex items-center gap-3 p-4 transition-colors sm:gap-4">
      <StepTile name={trigger?.icon ?? ""} />
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex items-center gap-2">
          {/* The link covers the whole row; the controls lie on top of it. */}
          <Link
            href={`/dashboard/workflows/${workflow.id}`}
            className="focus-visible:after:ring-ring/50 truncate text-sm font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-[3px] focus-visible:after:ring-inset"
          >
            {workflow.name}
          </Link>
          {workflow.isReadyMade && <Badge variant="secondary" className="shrink-0">Ready-made command</Badge>}
        </div>
        <p className="text-muted-foreground line-clamp-2 text-sm">{workflow.triggerType ? stepSummary(workflow.triggerType, workflow.triggerConfig) : "Pick what starts it"}</p>
        <Facts run={workflow.lastRun} shareStatus={shareStatus} />
        {workflow.lastRun?.status === "failed" && (
          <p className="text-destructive flex items-start gap-1.5 text-sm" suppressHydrationWarning>
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            Failed {savedAgo(workflow.lastRun.startedAt)}. Open its History to see why.
          </p>
        )}
        {workflow.offByPlan && !enabled && (
          <p className="flex items-start gap-1.5 text-sm text-amber-800 dark:text-amber-400" data-record="true">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            Your plan allows fewer workflows now. Switch another one off to use this one.
          </p>
        )}
      </div>
      <div className="relative flex shrink-0 items-center gap-2 sm:gap-3">
        <span className="text-muted-foreground hidden w-6 text-right text-sm sm:inline" aria-hidden>
          {enabled ? "On" : "Off"}
        </span>
        {/* The after: part makes it 44 px to a finger. */}
        <Switch
          className="relative after:absolute after:-inset-x-1.5 after:-inset-y-3.5"
          checked={enabled}
          disabled={pending}
          onCheckedChange={toggle}
          aria-label={`${workflow.name}, on or off`}
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton label={`More for ${workflow.name}`} variant="ghost" disabled={pending}>
              <EllipsisVertical />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem asChild className="min-h-11 md:min-h-0">
              <Link href={`/dashboard/workflows/${workflow.id}`}>
                <Pencil aria-hidden />
                Edit
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild className="min-h-11 md:min-h-0">
              <Link href={`/dashboard/workflows/${workflow.id}/share`}>
                <Share2 aria-hidden />
                Share
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" className="min-h-11 md:min-h-0" onSelect={() => setConfirming(true)}>
              <Trash2 aria-hidden />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {workflow.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              It stops right away, and its history goes with it.{shareStatus && shareStatus !== "refused" && " It also leaves the library. Copies others made keep working."}
              {workflow.triggerType === commandUsed.type && ` Its command goes too.${workflow.isReadyMade ? " You can add it again on the Commands page." : ""}`} This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={remove}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

/** "My workflows": each row opens the builder and has its own on/off switch. */
export function WorkflowList({ workflows, sharing }: { workflows: WorkflowListItem[]; sharing: Record<string, ShareStatus | null> }) {
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <ul className="divide-y">
        {workflows.map((workflow) => (
          <WorkflowRow key={workflow.id} workflow={workflow} shareStatus={sharing[workflow.id] ?? null} />
        ))}
      </ul>
    </Card>
  );
}
