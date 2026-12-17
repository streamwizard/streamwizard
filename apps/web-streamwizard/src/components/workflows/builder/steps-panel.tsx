"use client";

import { getStep, listSteps } from "@repo/workflows/catalog/registry";
import type { StepDef } from "@repo/workflows/catalog/types";
import { cn, Input, Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@repo/ui";
import { GripVertical, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { endOfMainPath, filterSteps, groupSteps, slotLabel } from "@/lib/workflows/step-sheet";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { StepIcon } from "../step-icon";
import { STEP_DRAG_TYPE } from "./canvas/use-step-drop";

function StepRow({ step, canClick, draggable, onPick }: { step: StepDef; canClick: boolean; draggable: boolean; onPick(): void }) {
  const setDragging = useWorkflowBuilderStore((s) => s.setDragging);
  return (
    <button
      type="button"
      disabled={!canClick && !draggable}
      onClick={() => canClick && onPick()}
      draggable={draggable}
      onDragStart={(e) => {
        e.dataTransfer.setData(STEP_DRAG_TYPE, step.type);
        e.dataTransfer.effectAllowed = "copy";
        setDragging(step.type);
      }}
      onDragEnd={() => setDragging(null)}
      className={cn(
        "hover:bg-muted flex w-full items-center gap-3 rounded-lg border p-2.5 text-left transition-colors",
        draggable && "cursor-grab active:cursor-grabbing",
        !canClick && "hover:bg-transparent",
      )}
    >
      <div className="bg-muted flex h-8 w-8 shrink-0 items-center justify-center rounded-md">
        <StepIcon name={step.icon} className="h-4 w-4" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{step.label}</p>
        <p className="text-muted-foreground text-xs">{step.help}</p>
      </div>
      {draggable && <GripVertical className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden />}
    </button>
  );
}

/**
 * Every step the catalog has, grouped and searchable, beside the canvas. It
 * stays open while the canvas is used: click a "+" to aim it, click a step to
 * add it there (or at the end of the main line), or drag a step onto any "+".
 * For the trigger it lists what can start a workflow instead.
 */
export function StepSheet() {
  const open = useWorkflowBuilderStore((s) => s.sheetOpen);
  const setOpen = useWorkflowBuilderStore((s) => s.setSheetOpen);
  const picker = useWorkflowBuilderStore((s) => s.picker);
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const pick = useWorkflowBuilderStore((s) => s.pick);
  const [query, setQuery] = useState("");

  const hasTrigger = definition.nodes.some((node) => getStep(node.type)?.kind === "trigger");
  const forTrigger = picker?.mode === "trigger" || !hasTrigger;
  const steps = useMemo(
    () => (forTrigger ? listSteps({ kind: "trigger" }) : listSteps().filter((step) => step.kind !== "trigger")),
    [forTrigger],
  );
  const groups = groupSteps(filterSteps(steps, query));
  const fallback = useMemo(() => endOfMainPath(definition), [definition]);
  const target = picker?.mode === "step" ? picker.at : null;
  const canClick = forTrigger || target !== null || fallback !== null;

  const where = forTrigger
    ? "Pick the Twitch event that starts it."
    : target
      ? `Adding ${slotLabel(definition, target)}. Click a step, or drag it onto any +.`
      : fallback
        ? `Click a step to add it ${slotLabel(definition, fallback)}, or drag it onto any +.`
        : "Click a + on the canvas to pick where a step goes, or drag one onto a +.";

  return (
    <Sheet open={open} onOpenChange={setOpen} modal={false}>
      <SheetContent
        side="left"
        className="w-[22rem] gap-0 p-0 sm:max-w-[22rem]"
        // The canvas stays usable: clicks there (a "+", a card) don't close the sheet.
        onInteractOutside={(e) => e.preventDefault()}
      >
        <SheetHeader className="border-b p-4">
          <SheetTitle>{forTrigger ? "What starts this workflow?" : "Steps"}</SheetTitle>
          <SheetDescription>{where}</SheetDescription>
          <div className="relative pt-2">
            <Search className="text-muted-foreground absolute top-1/2 left-2.5 mt-1 h-4 w-4 -translate-y-1/2" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={forTrigger ? "Search events" : "Search steps"} className="pl-8" />
          </div>
        </SheetHeader>
        <div className="flex-1 space-y-5 overflow-y-auto p-4">
          {groups.length === 0 && <p className="text-muted-foreground text-sm">Nothing matches that.</p>}
          {groups.map(([label, group]) => (
            <section key={label} className="space-y-2">
              <h3 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">{label}</h3>
              {group.map((step) => (
                <StepRow key={step.type} step={step} canClick={canClick} draggable={!forTrigger} onPick={() => pick(step.type)} />
              ))}
            </section>
          ))}
        </div>
      </SheetContent>
    </Sheet>
  );
}
