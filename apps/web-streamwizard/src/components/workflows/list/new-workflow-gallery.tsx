"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { Card, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Button } from "@repo/ui";
import { listSteps, missingProduct } from "@repo/workflows/catalog/registry";
import { STEP_PRODUCTS } from "@repo/workflows/catalog/types";
import { WORKFLOW_TEMPLATES } from "@repo/workflows/templates/templates";
import { createBlankWorkflow, createWorkflowFromTemplate } from "@/actions/workflows/manage";
import { StepIcon } from "@/components/workflows/step-icon";
import { answerOr } from "@/lib/answer-or";
import { browserTimeZone } from "@/lib/workflows/time-zone";

const TRIGGERS = listSteps({ kind: "trigger" });

/** Ready-made recipes first, "start from scratch" last. Each makes the workflow and opens it in the builder. */
export function NewWorkflowGallery({ atLimit, products }: { atLimit: boolean; products: readonly string[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function create(make: () => Promise<{ data: { workflowId: string } | null; error: string | null }>) {
    startTransition(async () => {
      const { data, error } = await answerOr(make(), {
        data: null,
        error: "StreamWizard didn't answer. Check if the new workflow is in your list before you try again.",
      });
      if (error || !data) {
        toast.error(error ?? "Couldn't make that workflow. Try again in a minute.");
        return;
      }
      router.push(`/dashboard/workflows/${data.workflowId}`);
    });
  }

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {WORKFLOW_TEMPLATES.map((template) => (
        <Card key={template.slug} className="p-0">
          <button
            type="button"
            className="hover:bg-muted/50 flex h-full w-full items-start gap-3 rounded-xl p-4 text-left transition-colors disabled:opacity-50"
            disabled={pending || atLimit}
            onClick={() => create(() => createWorkflowFromTemplate(template.slug, browserTimeZone()))}
          >
            <div className="bg-primary/10 text-primary flex h-10 w-10 shrink-0 items-center justify-center rounded-lg">
              <StepIcon name={template.icon} className="h-5 w-5" />
            </div>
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
            {TRIGGERS.map((trigger) => {
              const missing = missingProduct(trigger, products);
              return (
                <DropdownMenuItem
                  key={trigger.type}
                  disabled={missing !== null}
                  onSelect={() => create(() => createBlankWorkflow(trigger.type, browserTimeZone()))}
                >
                  <StepIcon name={trigger.icon} className="mr-2 h-4 w-4" />
                  {trigger.label}
                  {missing && <span className="ml-auto pl-4 text-xs">Comes with {STEP_PRODUCTS[missing]}</span>}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      </Card>
    </div>
  );
}
