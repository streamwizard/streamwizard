"use client";

import { TableCell } from "@repo/ui";
import { savedAgo } from "@repo/ui/components/restore-changes-dialog";
import { getStep } from "@repo/workflows/catalog/registry";
import { TriangleAlert } from "lucide-react";
import { useOptimistic } from "react";
import { toast } from "sonner";
import { deleteWorkflow, setWorkflowEnabled } from "@/actions/workflows/manage";
import { OnOffSwitch } from "@/components/shared/on-off-switch";
import { RowMenu } from "@/components/shared/row-menu";
import { OpenRow, OwnCell, RowName, SelectCell } from "@/components/shared/table/rows";
import { StartLabel } from "@/components/workflows/library/start-label";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { RowSelection } from "@/hooks/use-selection";
import { requestOrFail } from "@/lib/actions/guard-request";
import { SHARE_STATUS_TEXT, type ShareStatus } from "@/lib/workflows/share-status";
import { deleteText, isOffByPlan, type ListedWorkflow, startText, startType } from "@/lib/workflows/table";

/** Why it needs a look, or nothing. */
function Problem({ workflow }: { workflow: ListedWorkflow }) {
  if (workflow.lastRun?.status === "failed") {
    return (
      <p className="text-destructive mt-1 flex items-start gap-1.5" suppressHydrationWarning>
        <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
        Failed {savedAgo(workflow.lastRun.startedAt)}. Open its History to see why.
      </p>
    );
  }
  if (!isOffByPlan(workflow)) return null;
  return (
    <p className="mt-1 flex items-start gap-1.5 text-amber-800 dark:text-amber-400" data-record="true">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      Your plan allows fewer workflows now. Switch another one off to use this one.
    </p>
  );
}

/** On its own in a column, or with "Ran" in front in the line under a name. */
function lastRunText({ lastRun }: ListedWorkflow, isInLine: boolean): string {
  if (!lastRun) return isInLine ? "Hasn't run yet" : "Not yet";
  if (lastRun.status === "running") return "Running now";
  return `${isInLine ? "Ran " : ""}${savedAgo(lastRun.startedAt)}`;
}

type WorkflowRowProps = { workflow: ListedWorkflow; shareStatus: ShareStatus | null; selection: RowSelection };

/** In a narrow table it is a small block, with the type and the last run in one line at the end. */
export function WorkflowRow({ workflow, shareStatus, selection }: WorkflowRowProps) {
  const { id, name } = workflow;
  const [enabled, setEnabled] = useOptimistic(workflow.enabled);
  const [, startTransition] = useActionTransition();
  const href = `/dashboard/workflows/${id}`;
  const type = startType(workflow.triggerType);
  const start = type && <StartLabel icon={getStep(workflow.triggerType ?? "")?.icon ?? ""} type={type} />;
  const note = [workflow.isReadyMade && "ready-made command", shareStatus && SHARE_STATUS_TEXT[shareStatus]].filter(Boolean).join(" · ");

  const toggle = (next: boolean) =>
    startTransition(async () => {
      setEnabled(next);
      const { error } = await requestOrFail(
        () => setWorkflowEnabled(id, next),
        (error) => ({ success: false, error }),
        `Couldn't switch it ${next ? "on" : "off"}: StreamWizard didn't answer. Check your connection and try again.`,
      );
      if (error) toast.error(error);
    });
  const remove = () =>
    startTransition(async () => {
      const { error } = await requestOrFail(
        () => deleteWorkflow(id),
        (error) => ({ success: false, error }),
        "StreamWizard didn't answer. Refresh the page to see if it's gone before you try again.",
      );
      if (error) toast.error(error);
      else toast.success("Workflow deleted");
    });

  return (
    <OpenRow opens={href} isSelected={selection.isSelected}>
      <SelectCell name={name} selection={selection} />
      <TableCell className="self-center py-0 pl-0 whitespace-normal @4xl:min-w-56 @4xl:py-3 @5xl:min-w-72">
        <h3 className="font-medium [overflow-wrap:anywhere]">
          <RowName name={name} opens={href} />
        </h3>
        {note && <p className="text-muted-foreground hidden text-xs @4xl:block">{note}</p>}
      </TableCell>
      <TableCell className="text-muted-foreground hidden @4xl:table-cell">{start}</TableCell>
      <TableCell className="order-last col-span-full pt-0 pr-4 pl-11 whitespace-normal @4xl:px-2 @4xl:pt-2">
        <div className="text-muted-foreground [overflow-wrap:anywhere] @4xl:text-foreground">
          <p className="line-clamp-2">{startText(workflow)}</p>
          <Problem workflow={{ ...workflow, enabled }} />
        </div>
        <div className="text-muted-foreground mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs @4xl:hidden [&_svg]:size-3.5">
          {start}
          <span suppressHydrationWarning>{lastRunText(workflow, true)}</span>
          {note && <span>{note}</span>}
        </div>
      </TableCell>
      <TableCell className="text-muted-foreground hidden @4xl:table-cell" suppressHydrationWarning>
        {lastRunText(workflow, false)}
      </TableCell>
      <OwnCell className="py-0 @4xl:w-px @4xl:py-2">
        <div className="flex items-center gap-2">
          <OnOffSwitch name={name} on={enabled} onToggle={toggle} />
        </div>
      </OwnCell>
      <OwnCell className="py-0 pl-0 pr-2 @4xl:w-px @4xl:py-2 @4xl:pl-2">
        <RowMenu
          name={name}
          workflowHref={href}
          shareHref={`${href}/share`}
          remove={{ label: "Delete", title: `Delete ${name}?`, text: deleteText([workflow], { [id]: shareStatus }), onConfirm: remove }}
        />
      </OwnCell>
    </OpenRow>
  );
}
