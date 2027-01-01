"use client";

import {
  Button,
  cn,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Skeleton,
} from "@repo/ui";
import { ArrowLeft, Library } from "lucide-react";
import { useCallback, useState } from "react";
import { browseLibrary, readSharedWorkflow } from "@/actions/workflows/library";
import { CopyWorkflowButton } from "@/components/workflows/library/copy-workflow-button";
import { LibraryCards, LibraryFacts } from "@/components/workflows/library/library-cards";
import { WorkflowSteps } from "@/components/workflows/library/workflow-steps";
import { useLoad } from "@/hooks/workflows/use-load";

const BODY = "min-h-0 flex-1 overflow-y-auto px-4 pb-4 sm:px-6 sm:pb-6";

function LoadFailed({ error, onRetry }: { error: string; onRetry(): void }) {
  return (
    <div className="space-y-3" role="alert">
      <p className="text-sm">{error}</p>
      <Button type="button" variant="outline" className="h-11 md:h-9" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

function SharedList({ hidden, onPick }: { hidden: boolean; onPick(slug: string): void }) {
  const list = useLoad(browseLibrary);
  return (
    // Stays in place under an open workflow, so going back doesn't load again or lose the scroll.
    <div className={cn(BODY, hidden && "hidden")}>
      {list.status === "loading" && (
        <div className="grid gap-3 sm:grid-cols-2" role="status" aria-label="Loading the library">
          {[0, 1, 2, 3].map((n) => (
            <Skeleton key={n} className="h-28 rounded-xl" />
          ))}
        </div>
      )}
      {list.status === "failed" && <LoadFailed error={list.error} onRetry={list.retry} />}
      {list.status === "ready" && list.data.length > 0 && <LibraryCards workflows={list.data} onPick={onPick} />}
      {list.status === "ready" && list.data.length === 0 && (
        <Empty className="h-full">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Library />
            </EmptyMedia>
            <EmptyTitle>Nothing in here yet</EmptyTitle>
            <EmptyDescription>Made something good? Pick Share in the menu next to your workflow and be the first.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </div>
  );
}

function SharedWorkflow({ slug, atLimit }: { slug: string; atLimit: boolean }) {
  const workflow = useLoad(useCallback(() => readSharedWorkflow(slug), [slug]));
  if (workflow.status !== "ready") {
    return (
      <div className={BODY}>
        {workflow.status === "failed" ? (
          <LoadFailed error={workflow.error} onRetry={workflow.retry} />
        ) : (
          <div className="space-y-3" role="status" aria-label="Loading the workflow">
            <Skeleton className="h-7 w-56" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-16 rounded-lg" />
            <Skeleton className="h-16 rounded-lg" />
          </div>
        )}
      </div>
    );
  }
  const { name, description, outline } = workflow.data;
  return (
    <>
      <div className={cn(BODY, "space-y-6")}>
        <div className="space-y-2">
          <h2 className="text-lg font-semibold [overflow-wrap:anywhere]">{name}</h2>
          <p className="text-sm whitespace-pre-line [overflow-wrap:anywhere]">{description}</p>
          <LibraryFacts workflow={workflow.data} />
        </div>
        <section className="space-y-3">
          <h3 className="text-sm font-medium">What it does, step by step</h3>
          <WorkflowSteps steps={outline} />
        </section>
      </div>
      <div className="-mt-4 flex flex-col gap-3 border-t p-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <p className="text-muted-foreground text-sm">
          {atLimit ? "Your list is full. Delete a workflow to make room for this one." : "You get your own copy, switched off until you say so."}
        </p>
        <CopyWorkflowButton slug={slug} atLimit={atLimit} />
      </div>
    </>
  );
}

/** Workflows other streamers shared: the list, and one workflow with its steps. `startsOn`: the one that is open first. */
export function LibraryTab({ startsOn, atLimit }: { startsOn: string | null; atLimit: boolean }) {
  const [slug, setSlug] = useState(startsOn);
  return (
    <>
      {slug !== null && (
        <Button type="button" variant="ghost" size="sm" className="mx-1 h-11 w-fit sm:mx-3 md:h-8" onClick={() => setSlug(null)}>
          <ArrowLeft aria-hidden />
          All workflows
        </Button>
      )}
      <SharedList hidden={slug !== null} onPick={setSlug} />
      {slug !== null && <SharedWorkflow key={slug} slug={slug} atLimit={atLimit} />}
    </>
  );
}
