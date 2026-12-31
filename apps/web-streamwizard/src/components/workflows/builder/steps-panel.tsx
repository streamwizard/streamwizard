"use client";

import { getStep, listSteps } from "@repo/workflows/catalog/registry";
import type { StepDef } from "@repo/workflows/catalog/types";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger, Button, cn, Input } from "@repo/ui";
import { GripVertical, Search, TriangleAlert, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useBrowserValue } from "@/hooks/use-browser-value";
import { filterSteps, groupSteps, hasStep, slotLabel, stepNote } from "@/lib/workflows/step-sheet";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { StepIcon } from "@/components/shared/workflows/step-icon";
import { useBuilderOptions } from "./builder-options";
import { STEP_DRAG_TYPE } from "./canvas/use-step-drop";
import { DiscordServerHint } from "./discord-server-hint";

type StepRowProps = { step: StepDef; note: string | null; canClick: boolean; draggable: boolean; onPick(): void };

function StepRow({ step, note, canClick, draggable, onPick }: StepRowProps) {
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
        {note && (
          <p className="mt-1 flex items-start gap-1 text-xs text-amber-600" data-record="true">
            <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0" />
            {note}
          </p>
        )}
      </div>
      {draggable && <GripVertical className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden />}
    </button>
  );
}

/** Which providers the step list shows open, per browser. */
const OPEN_KEY = "sw.workflows.step-list-open";

function readStored(): string | null {
  try {
    return localStorage.getItem(OPEN_KEY);
  } catch {
    return null;
  }
}

function toProviders(stored: string | null): string[] {
  try {
    const raw = JSON.parse(stored ?? "[]");
    return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string").slice(0, 20) : [];
  } catch {
    return [];
  }
}

function saveOpenProviders(open: readonly string[]): void {
  try {
    localStorage.setItem(OPEN_KEY, JSON.stringify(open));
  } catch {
    // Storage off (private mode): it just doesn't remember.
  }
}

/**
 * The right panel while no step is selected: every step this
 * account has, grouped and searchable. Click a "+" to aim it, then click a step to add it
 * there, or drag a step onto any "+". With no "+" picked, a click does nothing. For the
 * trigger it lists what can start a workflow instead.
 */
export function StepsPanel() {
  const picker = useWorkflowBuilderStore((s) => s.picker);
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const pick = useWorkflowBuilderStore((s) => s.pick);
  const openPicker = useWorkflowBuilderStore((s) => s.openPicker);
  const [query, setQuery] = useState("");
  // Providers the streamer opened, kept in this browser. All closed at first; a search opens them all.
  const stored = useBrowserValue(readStored, null);
  // What was opened since: it also works with storage off.
  const [changed, setChanged] = useState<readonly string[] | null>(null);
  const opened = changed ?? toProviders(stored);

  const { plan } = useBuilderOptions();
  const select = useWorkflowBuilderStore((s) => s.select);
  const trigger = definition.nodes.find((node) => getStep(node.type)?.kind === "trigger");
  const hasTrigger = trigger !== undefined;
  const forTrigger = picker?.mode === "trigger" || !hasTrigger;
  const steps = useMemo(
    () => (forTrigger ? listSteps({ kind: "trigger" }) : listSteps().filter((step) => step.kind !== "trigger")).filter((step) => hasStep(step, plan)),
    [forTrigger, plan],
  );
  const groups = groupSteps(filterSteps(steps, query));
  const searching = query.trim() !== "";
  const open = groups.map((g) => g.label).filter((label) => searching || opened.includes(label));
  const aimed = picker?.mode === "step" ? picker.at : null;
  const target = aimed && definition.nodes.some((n) => n.id === aimed.from) ? aimed : null;
  const canClick = forTrigger || target !== null;

  const searchLabel = forTrigger ? "Search what can start it" : "Search steps";
  const where = forTrigger
    ? hasTrigger
      ? "Pick what starts it instead. Its own settings start over, your steps stay."
      : "Pick what starts it."
    : target
      ? `Adding ${slotLabel(definition, target)}. Click a step, or drag it onto any +.`
      : "Click a + on the canvas to pick where a step goes, or drag one onto a +.";

  return (
    <aside className="bg-card flex h-full w-full flex-col border-l md:w-[360px]">
      <div className="space-y-1 border-b p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="font-medium">{forTrigger ? "What starts this workflow?" : "Steps"}</p>
          {/* On a phone or tablet the list covers the canvas; this is the way back. */}
          <Button type="button" variant="ghost" size="icon" className="-my-2 -mr-2 lg:hidden" onClick={() => openPicker(null)} aria-label="Close the step list">
            <X className="h-4 w-4" />
          </Button>
        </div>
        <p className="text-muted-foreground text-sm">{where}</p>
        {forTrigger && trigger && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              openPicker(null);
              select(trigger.id);
            }}
          >
            Keep it as it is
          </Button>
        )}
        <div className="relative pt-2">
          <Search className="text-muted-foreground absolute top-1/2 left-2.5 mt-1 h-4 w-4 -translate-y-1/2" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={searchLabel} aria-label={searchLabel} className="pl-8" />
        </div>
      </div>
      <div className="flex-1 space-y-5 overflow-y-auto p-4">
          {groups.length === 0 && <p className="text-muted-foreground text-sm">Nothing matches that.</p>}
          {groups.length > 0 && (
            <Accordion
              type="multiple"
              value={open}
              onValueChange={(next) => {
                if (searching) return;
                setChanged(next);
                saveOpenProviders(next);
              }}
              className="-mt-2"
            >
              {groups.map((group) => (
                // The panel pads its content; the line runs the panel's full width anyway.
                <AccordionItem key={group.label} value={group.label} className="-mx-4 border-b px-4">
                  <AccordionTrigger className="text-muted-foreground py-3 text-sm font-medium tracking-wide uppercase hover:no-underline">
                    <span className="flex items-center gap-2" data-record="true">
                      {group.label}
                      <span className="text-muted-foreground/60 font-normal normal-case tabular-nums">{group.categories.reduce((n, c) => n + c.steps.length, 0)}</span>
                    </span>
                  </AccordionTrigger>
                  <AccordionContent className="space-y-3 pb-3">
                    {group.provider === "discord" && <DiscordServerHint />}
                    {group.categories.map(({ category, steps: categorySteps }) => (
                      <div key={category ?? "-"} className="space-y-2">
                        {category && (
                          <h4 className="text-muted-foreground/80 pl-1 text-xs font-medium" data-record="true">
                            {category}
                          </h4>
                        )}
                        {categorySteps.map((step) => (
                          <StepRow
                            key={step.type}
                            step={step}
                            note={stepNote(step, definition)}
                            canClick={canClick}
                            draggable={!forTrigger}
                            onPick={() => pick(step.type)}
                          />
                        ))}
                      </div>
                    ))}
                  </AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
          )}
      </div>
    </aside>
  );
}
