"use client";

import { Button, Spinner } from "@repo/ui";
import { createWorkflowFromShared } from "@/actions/workflows/share";
import { useCreateWorkflow } from "@/hooks/workflows/use-create-workflow";
import { browserTimeZone } from "@/lib/workflows/time-zone";

/** Makes your own copy of a shared workflow and opens it in the builder. */
export function CopyWorkflowButton({ slug, atLimit }: { slug: string; atLimit: boolean }) {
  const { creating, create } = useCreateWorkflow();

  return (
    <Button
      className="h-11 shrink-0 md:h-9"
      onClick={() => create(slug, () => createWorkflowFromShared(slug, browserTimeZone()))}
      disabled={creating !== null || atLimit}
    >
      {creating && <Spinner />}
      Use this workflow
    </Button>
  );
}
