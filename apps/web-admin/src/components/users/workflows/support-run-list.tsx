import type { SupportRun } from "@repo/supabase/queries/workflows/support";
import { Badge } from "@repo/ui/components/ui/badge";
import { getStep } from "@repo/workflows/catalog/registry";
import { describeEvent } from "@repo/workflows/events/describe";
import { NeutralEventSchema } from "@repo/workflows/events/types";
import { When } from "@/components/users/detail";
import { cn } from "@/lib/utils";

const STATUS_CLASS: Record<string, string> = {
  succeeded: "text-emerald-600 dark:text-emerald-400",
  failed: "text-red-600 dark:text-red-400",
  skipped: "text-amber-600 dark:text-amber-400",
  running: "text-blue-600 dark:text-blue-400",
};

const OUTCOME_CLASS: Record<string, string> = {
  failed: "text-red-600 dark:text-red-400",
  skipped: "text-amber-600 dark:text-amber-400",
  rescheduled: "text-blue-600 dark:text-blue-400",
};

function what(run: SupportRun): string {
  const event = NeutralEventSchema.safeParse(run.trigger_event);
  return event.success ? describeEvent(event.data) : "Unreadable event";
}

function workflowName(run: SupportRun): string {
  const workflow = Array.isArray(run.workflows) ? run.workflows[0] : run.workflows;
  return workflow?.name ?? "Deleted workflow";
}

/** A streamer's runs with their full step log, opened one at a time. */
export function SupportRunList({ runs }: { runs: SupportRun[] }) {
  return (
    <div className="divide-y rounded-lg border">
      {runs.map((run) => (
        <details key={run.id} className="group">
          <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm">
            <span className={cn("w-20 font-medium", STATUS_CLASS[run.status])}>{run.status}</span>
            <span className="min-w-0 flex-1 truncate">
              <span className="font-medium">{workflowName(run)}</span> <span className="text-muted-foreground">· {what(run)}</span>
            </span>
            {run.is_test && <Badge variant="outline">Test</Badge>}
            <span className="text-muted-foreground text-xs">
              <When iso={run.started_at} />
            </span>
          </summary>
          <div className="space-y-2 bg-muted/30 px-3 py-3 text-sm">
            <p className="text-muted-foreground font-mono text-xs break-all">
              run {run.id} · workflow {run.workflow_id} v{run.version} · chain depth {run.chain_depth}
            </p>
            {run.error && <p className="text-red-600 dark:text-red-400">{run.error}</p>}
            {run.workflow_run_steps.length === 0 && <p className="text-muted-foreground">No steps ran.</p>}
            <ol className="space-y-1.5">
              {run.workflow_run_steps.map((step) => (
                <li key={step.seq} className="space-y-0.5">
                  <p>
                    <span className="text-muted-foreground tabular-nums">{step.seq}.</span>{" "}
                    <span className="font-medium">{getStep(step.step_type)?.label ?? step.step_type}</span>{" "}
                    <span className="text-muted-foreground font-mono text-xs">{step.node_id}</span>{" "}
                    <span className={cn("font-medium", OUTCOME_CLASS[step.outcome])}>{step.outcome}</span>
                    {step.message && <span className="text-muted-foreground">: {step.message}</span>}
                  </p>
                  {step.detail !== null && (
                    <pre className="bg-background overflow-x-auto rounded border p-2 font-mono text-xs">{JSON.stringify(step.detail, null, 2)}</pre>
                  )}
                </li>
              ))}
            </ol>
          </div>
        </details>
      ))}
    </div>
  );
}
