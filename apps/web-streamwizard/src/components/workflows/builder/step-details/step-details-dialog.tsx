"use client";

import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Skeleton, Spinner, cn } from "@repo/ui";
import { getStep } from "@repo/workflows/catalog/registry";
import { usesOfStep } from "@repo/workflows/definition/usage";
import { listVariables } from "@repo/workflows/definition/variables";
import { ArrowRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getStepRuns } from "@/actions/workflows/step-runs";
import { requestOrFail } from "@/lib/actions/guard-request";
import type { StepRunEntry } from "@/lib/workflows/step-runs";
import { useContentHeight } from "@/hooks/workflows/use-content-height";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { StepIcon } from "@/components/shared/workflows/step-icon";
import { StepRunsList } from "./step-runs-list";

const TYPE_WORDS = { string: "text", number: "number", boolean: "yes or no" } as const;

/** Waits this long after a run message before reloading, so a burst of steps is one fetch. */
const RELOAD_DELAY_MS = 600;

/** How long the window takes to grow or shrink to its content. */
const HEIGHT_MS = 300;

function Section({ title, busy, className, children }: { title: string; busy?: boolean; className?: string; children: React.ReactNode }) {
  return (
    <section className={cn("space-y-2", className)}>
      <h3 className="text-muted-foreground flex items-center gap-2 text-xs font-medium tracking-wide uppercase" data-record="true">
        {title}
        {busy && <Spinner className="h-3 w-3" aria-label="Loading" />}
      </h3>
      {children}
    </section>
  );
}

/** Stand-in rows shaped like the runs list while it loads. */
function RunsSkeleton() {
  return (
    <div className="divide-y rounded-lg border" aria-busy="true" aria-label="Loading runs">
      {[0, 1, 2].map((row) => (
        <div key={row} className="flex items-center gap-2 px-3 py-3">
          <Skeleton className="h-4 w-4 rounded-full" />
          <Skeleton className="h-5 w-10" />
          <Skeleton className="h-3 w-32" />
          <Skeleton className="ml-auto h-5 w-20" />
        </div>
      ))}
    </div>
  );
}

/**
 * One step, in full: the values it gives later steps, which steps use them,
 * and every recent run (test and live) with what it did and gave that time.
 * Reloads its runs while open as run messages arrive.
 */
export function StepDetailsDialog({ workflowId }: { workflowId: string }) {
  const nodeId = useWorkflowBuilderStore((s) => s.detailsFor);
  const openDetails = useWorkflowBuilderStore((s) => s.openDetails);
  const select = useWorkflowBuilderStore((s) => s.select);
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const runTick = useWorkflowBuilderStore((s) => s.runTick);
  const [runs, setRuns] = useState<StepRunEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const loadedFor = useRef<string | null>(null);
  const { ref: contentRef, height, animating } = useContentHeight(HEIGHT_MS);

  // Another step's runs must not show under this one while its own load, and the
  // window opens empty each time. Reset while rendering, so the old ones never paint.
  const [runsOf, setRunsOf] = useState(nodeId);
  if (runsOf !== nodeId) {
    setRunsOf(nodeId);
    setRuns(null);
    setError(null);
  }

  const node = definition.nodes.find((n) => n.id === nodeId);
  const step = node ? getStep(node.type) : undefined;
  const gives = useMemo(() => listVariables(definition).filter((v) => v.nodeId === nodeId && !v.hidden), [definition, nodeId]);
  const usedBy = useMemo(() => (nodeId ? usesOfStep(definition, nodeId) : []), [definition, nodeId]);

  useEffect(() => {
    if (!nodeId) {
      loadedFor.current = null;
      return;
    }
    let live = true;
    // The first load is at once; reloads after a run message wait for the burst to settle.
    const delay = loadedFor.current === nodeId ? RELOAD_DELAY_MS : 0;
    loadedFor.current = nodeId;
    const timer = setTimeout(
      async () => {
        setLoading(true);
        const result = await requestOrFail(
          () => getStepRuns(workflowId, nodeId),
          (error) => ({ runs: [], error }),
          "Couldn't load this step's runs. Try again in a minute.",
        );
        if (!live) return;
        setRuns(result.runs);
        setError(result.error);
        setLoading(false);
      },
      delay,
    );
    return () => {
      live = false;
      clearTimeout(timer);
      setLoading(false);
    };
    // runTick is only a reason to reload.
  }, [workflowId, nodeId, runTick]);

  const name = node?.label ?? step?.label ?? "This step";

  return (
    <Dialog open={nodeId !== null && node !== undefined} onOpenChange={(open) => !open && openDetails(null)}>
      <DialogContent className="flex max-h-[85vh] max-w-xl flex-col gap-4 overflow-hidden">
        <DialogHeader className="flex-row items-center gap-3 space-y-0">
          <div className="bg-muted flex h-9 w-9 shrink-0 items-center justify-center rounded-lg">
            <StepIcon name={step?.icon ?? ""} className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <DialogTitle className="truncate">{name}</DialogTitle>
            <DialogDescription data-record="true">{step?.label ?? "Step details"}</DialogDescription>
          </div>
        </DialogHeader>

        {/* The step's own facts stay put; only the runs list scrolls. */}
        <div className="flex min-h-0 flex-1 flex-col gap-5">
            <Section title="Gives to other steps" className="shrink-0">
              {gives.length === 0 ? (
                <p className="text-muted-foreground text-sm" data-record="true">
                  This step doesn&apos;t give values to other steps.
                </p>
              ) : (
                <ul className="flex flex-wrap gap-1.5">
                  {gives.map((v) => (
                    <li key={v.path} className="bg-muted rounded-md px-2 py-1 text-xs" data-record="true">
                      {v.label} <span className="text-muted-foreground">· {TYPE_WORDS[v.type]}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            <Section title="Used by" className="shrink-0">
              {usedBy.length === 0 ? (
                <p className="text-muted-foreground text-sm" data-record="true">
                  {gives.length === 0 ? "Nothing to use." : "No step uses these values yet. Type @ in a later step to add one."}
                </p>
              ) : (
                <ul className="max-h-32 space-y-1 overflow-y-auto">
                  {usedBy.map((use) => (
                    <li key={`${use.nodeId}:${use.setting}:${use.path}`}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-auto w-full justify-start gap-2 px-2 py-1.5 text-left text-sm font-normal"
                        onClick={() => {
                          openDetails(null);
                          select(use.nodeId);
                        }}
                      >
                        <span className="font-medium">{use.stepName}</span>
                        <ArrowRight className="text-muted-foreground h-3 w-3 shrink-0" />
                        <span className="text-muted-foreground truncate">
                          {use.setting} uses {use.valueLabel}
                        </span>
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            {/* First load: placeholder rows. A reload keeps the list and spins by the title. */}
            <Section title="Runs" busy={loading && runs !== null} className="flex min-h-0 flex-col">
              {/* Its height follows the list, animated, so the window grows smoothly when runs arrive;
                  past the window's max height flex shrinks it and the list scrolls. */}
              <div
                className={cn(
                  "-mr-3 min-h-0 overscroll-contain pr-3 transition-[height] ease-out motion-reduce:transition-none",
                  // No scrollbar flashing while the box catches up with its content.
                  animating ? "overflow-hidden" : "overflow-y-auto",
                )}
                style={{ height, transitionDuration: `${HEIGHT_MS}ms` }}
              >
                <div ref={contentRef}>
                  {error ? (
                    <p className="text-sm text-red-600">{error}</p>
                  ) : runs === null ? (
                    <RunsSkeleton />
                  ) : (
                    <StepRunsList runs={runs} />
                  )}
                </div>
              </div>
            </Section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
