"use client";

import { cn } from "@repo/ui";
import type { InsertPoint } from "@repo/workflows/definition/edit";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { slotLabel } from "@/lib/workflows/step-sheet";
import { sameSlot } from "./drop-slots";

/** The drag data a step from the sheet carries: its catalog type. */
export const STEP_DRAG_TYPE = "application/x-streamwizard-step";

/** The drag data a card on the canvas carries when it's moved: its node id. */
export const MOVE_DRAG_TYPE = "application/x-streamwizard-move";

/** What a "+" is called: "Add a step after Send chat message". Many are on screen at once. */
export function useSlotName(at: InsertPoint): string {
  return `Add a step ${useWorkflowBuilderStore((s) => slotLabel(s.definition, at))}`;
}

/**
 * How a "+" looks: normal; bigger while a step is dragged; filled when the
 * sheet is aimed at it or a drag would land on it. The canvas itself takes
 * the drop (workflow-canvas.tsx) and picks the nearest "+". Not in the
 * primary color: in light mode that is nearly white.
 */
export function useSlotLook(at: InsertPoint, base: string, idle: string): string {
  const dragging = useWorkflowBuilderStore((s) => s.dragging !== null);
  const active = useWorkflowBuilderStore(
    (s) => sameSlot(s.dropAt, at) || (s.dropAt === null && s.picker?.mode === "step" && sameSlot(s.picker.at, at)),
  );
  return cn(
    // The icon inside takes no pointer events, so a drag over the middle of a + reaches the canvas's drop handling.
    "nodrag nopan bg-background hover:border-foreground hover:text-foreground flex items-center justify-center rounded-full border transition-all [&_svg]:pointer-events-none",
    base,
    dragging ? "h-12 w-12 border-2 border-dashed border-foreground/60" : idle,
    active && "border-foreground bg-foreground text-background hover:text-background border-solid",
  );
}
