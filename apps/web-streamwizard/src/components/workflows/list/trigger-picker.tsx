"use client";

import { Input } from "@repo/ui";
import { listSteps } from "@repo/workflows/catalog/registry";
import { Search } from "lucide-react";
import { useState } from "react";
import { createBlankWorkflow } from "@/actions/workflows/manage";
import { CreateButton } from "@/components/shared/workflows/create-button";
import { useCreateWorkflow } from "@/hooks/workflows/use-create-workflow";
import { filterSteps, groupSteps, hasStep } from "@/lib/workflows/step-sheet";
import { browserTimeZone } from "@/lib/workflows/time-zone";

type TriggerPickerProps = { plan: { allowedStepTypes: string[] | null; products: string[] } };

const TRIGGERS = listSteps({ kind: "trigger" });

/** Everything that can start a workflow on this account. A click makes the workflow and opens it in the builder. */
export function TriggerPicker({ plan }: TriggerPickerProps) {
  const { creating, create } = useCreateWorkflow();
  const [query, setQuery] = useState("");

  // Only what this account can use: a trigger that needs another product or plan isn't shown.
  const usable = TRIGGERS.filter((step) => hasStep(step, plan));
  const groups = groupSteps(filterSteps(usable, query)).map(({ provider, label, categories }) => ({
    provider,
    label,
    steps: categories.flatMap((category) => category.steps),
  }));

  return (
    <div className="space-y-8">
      <div className="relative max-w-md">
        <Search className="text-muted-foreground absolute top-1/2 left-3 size-4 -translate-y-1/2" aria-hidden />
        <Input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search, like raid or command"
          aria-label="Search what can start it"
          className="bg-card h-11 pl-9 md:h-9"
        />
      </div>
      {groups.length === 0 && <p className="text-muted-foreground text-sm">Nothing matches that. Try another word.</p>}
      {groups.map(({ provider, label, steps }) => (
        <section key={provider} className="space-y-3">
          <h2 className="text-lg font-semibold" data-record="true">{label}</h2>
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {steps.map((step) => (
              <li key={step.type}>
                <CreateButton
                  icon={step.icon}
                  title={step.label}
                  text={step.help}
                  look="card"
                  busy={creating === step.type}
                  disabled={creating !== null}
                  onClick={() => create(step.type, () => createBlankWorkflow(step.type, browserTimeZone()))}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
