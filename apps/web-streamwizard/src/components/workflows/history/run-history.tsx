"use client";

import { Badge, Button, Collapsible, CollapsibleContent, CollapsibleTrigger } from "@repo/ui";
import { ChevronRight, RotateCcw } from "lucide-react";
import { asksBeforeTest, type PreviewAction } from "@repo/workflows/try-it-preview";
import { useState } from "react";
import { useActionTransition } from "@/hooks/use-action-transition";
import { toast } from "sonner";
import { previewReplay, replayWorkflowRun } from "@/actions/workflows/run";
import { requestOrFail } from "@/lib/actions/guard-request";
import type { RunHistoryItem } from "@/lib/workflows/history";
import { TestConfirm } from "../test-confirm";

type RunHistoryProps = { runs: RunHistoryItem[]; retentionDays: number };

/** A run's status as a badge, shared with the step details window. */
export const RUN_STATUS: Record<string, { label: string; className: string }> = {
  succeeded: { label: "Done", className: "bg-emerald-500/10 text-emerald-600" },
  failed: { label: "Failed", className: "bg-red-500/10 text-red-600" },
  skipped: { label: "Skipped", className: "bg-amber-500/10 text-amber-600" },
  cancelled: { label: "Stopped", className: "bg-muted text-muted-foreground" },
  running: { label: "Running", className: "bg-blue-500/10 text-blue-600" },
};

const OUTCOME: Record<string, string> = { ok: "done", skipped: "skipped", failed: "failed", rescheduled: "waiting", waiting: "waiting" };

export const RUN_TIME = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function RunRow({ run }: { run: RunHistoryItem }) {
  const [pending, startTransition] = useActionTransition();
  const status = RUN_STATUS[run.status] ?? { label: run.status, className: "bg-muted" };

  const [confirming, setConfirming] = useState<PreviewAction[] | null>(null);

  async function runAgain() {
    const { error } = await requestOrFail(
      () => replayWorkflowRun(run.id),
      (error) => ({ success: false, error }),
      "StreamWizard didn't answer. Look for a new run here before you try again: it may have run.",
    );
    if (error) toast.error(error);
    else toast.success("Running it again with the same event.");
  }

  /** Asks first when it does something to a viewer or the channel, like Try it. */
  function replay() {
    startTransition(async () => {
      const { actions, error } = await requestOrFail(
        () => previewReplay(run.id),
        (error) => ({ actions: [], error }),
        "StreamWizard didn't answer, so nothing was run. Check your connection and try again.",
      );
      if (error) toast.error(error);
      else if (asksBeforeTest(actions)) setConfirming(actions);
      else await runAgain();
    });
  }

  return (
    <Collapsible className="rounded-lg border">
      <div className="flex items-center gap-3 p-3">
        <CollapsibleTrigger className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <ChevronRight className="h-4 w-4 shrink-0 transition-transform [[data-state=open]_&]:rotate-90" />
          <div className="min-w-0">
            <p className="truncate text-sm">{run.what}</p>
            <p className="text-muted-foreground text-xs">{RUN_TIME.format(new Date(run.startedAt))}</p>
            {run.problem && <p className="line-clamp-2 text-xs text-red-600 [[data-state=open]_&]:line-clamp-none">{run.problem}</p>}
          </div>
        </CollapsibleTrigger>
        {run.isTest && <Badge variant="outline">Test</Badge>}
        <span className={`rounded px-2 py-0.5 text-xs font-medium ${status.className}`}>{status.label}</span>
        <Button type="button" variant="ghost" size="icon" disabled={pending} onClick={replay} aria-label="Run again with this event">
          <RotateCcw className="h-4 w-4" />
        </Button>
      </div>
      <CollapsibleContent className="space-y-1 border-t px-10 py-3 text-sm">
        {run.steps.length === 0 && <p className="text-muted-foreground">No steps ran.</p>}
        {run.steps.map((step) => (
          <p key={step.seq}>
            <span className="font-medium">{step.label}</span>{" "}
            <span className="text-muted-foreground">
              {OUTCOME[step.outcome] ?? step.outcome}
              {step.message ? `: ${step.message}` : ""}
            </span>
          </p>
        ))}
      </CollapsibleContent>
      <TestConfirm
        replay
        actions={confirming}
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          setConfirming(null);
          startTransition(runAgain);
        }}
      />
    </Collapsible>
  );
}

/** What this workflow did lately, newest first, with "run it again" on each. */
export function RunHistory({ runs, retentionDays }: RunHistoryProps) {
  return (
    <section className="space-y-3">
      <div className="flex items-baseline justify-between">
        <h2 className="font-medium">History</h2>
        <span className="text-muted-foreground text-xs">Kept for {retentionDays} days</span>
      </div>
      {runs.length === 0 ? (
        <p className="text-muted-foreground text-sm">Nothing yet. Press Try it, or wait for it to run on stream.</p>
      ) : (
        <div className="space-y-2">
          {runs.map((run) => (
            <RunRow key={run.id} run={run} />
          ))}
        </div>
      )}
    </section>
  );
}
