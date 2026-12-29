"use client";

import { useCreateWorkflow } from "@/hooks/workflows/use-create-workflow";
import { Plus } from "lucide-react";
import {
  Button,
  Card,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@repo/ui";
import { listSteps, missingProduct } from "@repo/workflows/catalog/registry";
import { STEP_PRODUCTS } from "@repo/workflows/catalog/types";
import { WORKFLOW_TEMPLATES } from "@repo/workflows/templates/templates";
import { createBlankWorkflow, createWorkflowFromTemplate } from "@/actions/workflows/manage";
import { StepIcon } from "@/components/workflows/step-icon";
import { StepTile } from "@/components/workflows/step-tile";
import { groupSteps } from "@/lib/workflows/step-sheet";
import { browserTimeZone } from "@/lib/workflows/time-zone";

/** What can start a workflow, per provider. */
const TRIGGER_GROUPS = groupSteps(listSteps({ kind: "trigger" })).map(({ provider, label, categories }) => ({
  provider,
  label,
  triggers: categories.flatMap(({ steps }) => steps),
}));

/** Ready-made recipes first, "start from scratch" last. Each makes the workflow and opens it in the builder. */
export function NewWorkflowGallery({ atLimit, products }: { atLimit: boolean; products: readonly string[] }) {
  const { creating, create } = useCreateWorkflow();
  const pending = creating !== null;

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {WORKFLOW_TEMPLATES.map((template) => (
        <Card key={template.slug} className="p-0">
          <button
            type="button"
            className="hover:bg-muted/50 flex h-full w-full items-start gap-3 rounded-xl p-4 text-left transition-colors disabled:opacity-50"
            disabled={pending || atLimit}
            onClick={() => create(template.slug, () => createWorkflowFromTemplate(template.slug, browserTimeZone()))}
          >
            <StepTile name={template.icon} />
            <div className="min-w-0">
              <p className="font-medium" data-record="true">{template.name}</p>
              <p className="text-muted-foreground text-sm" data-record="true">{template.description}</p>
            </div>
          </button>
        </Card>
      ))}
      <Card className="flex items-center justify-center border-dashed p-4">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" disabled={pending || atLimit}>
              <Plus className="mr-1.5 h-4 w-4" />
              Start from scratch
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center">
            {TRIGGER_GROUPS.map(({ provider, label, triggers }) => {
              // Said once at the top when the whole provider needs the same product.
              const [first = null, ...others] = new Set(triggers.map((trigger) => missingProduct(trigger, products)));
              const missingAll = others.length === 0 ? first : null;
              return (
                <DropdownMenuGroup key={provider}>
                  <DropdownMenuLabel className="text-muted-foreground text-xs font-normal" data-record="true">
                    {missingAll ? `${label}: comes with ${STEP_PRODUCTS[missingAll]}` : label}
                  </DropdownMenuLabel>
                  {triggers.map((trigger) => {
                    const missing = missingProduct(trigger, products);
                    return (
                      <DropdownMenuItem
                        key={trigger.type}
                        disabled={missing !== null}
                        onSelect={() => create(trigger.type, () => createBlankWorkflow(trigger.type, browserTimeZone()))}
                      >
                        <StepIcon name={trigger.icon} className="mr-2 h-4 w-4" />
                        {trigger.label}
                        {missing && !missingAll && <span className="ml-auto pl-4 text-xs">Comes with {STEP_PRODUCTS[missing]}</span>}
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuGroup>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      </Card>
    </div>
  );
}
