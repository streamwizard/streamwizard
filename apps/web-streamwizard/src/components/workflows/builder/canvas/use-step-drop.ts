"use client";

import type { InsertPoint } from "@repo/workflows/definition/edit";
import { type DragEvent, useState } from "react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";

/** The drag data a step from the sheet carries: its catalog type. */
export const STEP_DRAG_TYPE = "application/x-streamwizard-step";

const carriesStep = (e: DragEvent) => e.dataTransfer.types.includes(STEP_DRAG_TYPE);

/**
 * Makes a "+" a drop target for steps dragged from the sheet: `over` while one
 * hovers it, and a drop inserts the step there, like a click on the sheet.
 */
export function useStepDrop(at: InsertPoint) {
  const insertAt = useWorkflowBuilderStore((s) => s.insertAt);
  const dragging = useWorkflowBuilderStore((s) => s.dragging !== null);
  const setDragging = useWorkflowBuilderStore((s) => s.setDragging);
  const [over, setOver] = useState(false);

  return {
    dragging,
    over,
    dropProps: {
      onDragEnter: (e: DragEvent) => {
        if (carriesStep(e)) setOver(true);
      },
      onDragOver: (e: DragEvent) => {
        if (!carriesStep(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => {
        setOver(false);
        const type = e.dataTransfer.getData(STEP_DRAG_TYPE);
        if (!type) return;
        e.preventDefault();
        setDragging(null);
        insertAt(at, type);
      },
    },
  };
}
