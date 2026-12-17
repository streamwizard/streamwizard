"use client";

import { listSteps } from "@repo/workflows/catalog/registry";
import type { StepDef, StepProvider } from "@repo/workflows/catalog/types";
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@repo/ui";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { StepIcon } from "../step-icon";

const GROUP_LABELS: Partial<Record<StepProvider, string>> = {
  twitch: "Twitch",
  overlay: "Overlay",
  flow: "Flow",
};

function groupByProvider(steps: StepDef[]): [string, StepDef[]][] {
  const groups = new Map<string, StepDef[]>();
  for (const step of steps) {
    const label = GROUP_LABELS[step.provider] ?? step.provider;
    groups.set(label, [...(groups.get(label) ?? []), step]);
  }
  return [...groups.entries()];
}

/** The list that opens from a "+" (what happens next) or from the trigger card (what starts it). */
export function StepPicker() {
  const picker = useWorkflowBuilderStore((s) => s.picker);
  const openPicker = useWorkflowBuilderStore((s) => s.openPicker);
  const pick = useWorkflowBuilderStore((s) => s.pick);

  const forTrigger = picker?.mode === "trigger";
  const steps = forTrigger ? listSteps({ kind: "trigger" }) : listSteps().filter((step) => step.kind !== "trigger");

  return (
    <CommandDialog
      open={picker !== null}
      onOpenChange={(open) => !open && openPicker(null)}
      title={forTrigger ? "What starts this workflow?" : "What happens next?"}
      description={forTrigger ? "Pick the Twitch event that starts it." : "Pick a step to add here."}
    >
      <CommandInput placeholder={forTrigger ? "Search events" : "Search steps"} />
      <CommandList>
        <CommandEmpty>Nothing matches that.</CommandEmpty>
        {groupByProvider(steps).map(([label, group]) => (
          <CommandGroup key={label} heading={label}>
            {group.map((step) => (
              <CommandItem key={step.type} value={`${step.label} ${step.help}`} onSelect={() => pick(step.type)}>
                <StepIcon name={step.icon} />
                <div className="min-w-0">
                  <p className="text-sm font-medium">{step.label}</p>
                  <p className="text-muted-foreground truncate text-xs">{step.help}</p>
                </div>
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
    </CommandDialog>
  );
}
