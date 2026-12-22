"use client";

import { useEffect, useState } from "react";
import { getWorkflowUses } from "@/actions/overlays/workflow-uses";
import { quoteNames } from "@/lib/overlays/workflow-uses";

/** In the "delete overlay" question: which workflows use something on it. Nothing when none do. */
export function WorkflowUsesNote({ sceneId }: { sceneId: string }) {
  const [names, setNames] = useState<string[]>([]);

  useEffect(() => {
    let current = true;
    getWorkflowUses(sceneId)
      .then(({ data }) => current && setNames([...new Set(data?.map((use) => use.workflowName))]))
      // Deleting works without the note.
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [sceneId]);

  if (names.length === 0) return null;
  return (
    <p className="text-sm text-foreground">
      {quoteNames(names)} {names.length === 1 ? "uses" : "use"} something on it and will skip those steps.
    </p>
  );
}
