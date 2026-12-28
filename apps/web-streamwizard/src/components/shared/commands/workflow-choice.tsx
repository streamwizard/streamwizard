"use client";

import { Label, RadioGroup, RadioGroupItem } from "@repo/ui";
import type { CommandWorkflow } from "@repo/supabase/queries/commands/chat-commands";
import { MessageCircle, Workflow } from "lucide-react";
import { OptionPicker } from "@/components/shared/fields/option-picker";
import { type CommandDraft, NEW_WORKFLOW } from "@/lib/commands/draft";
import { FieldError } from "./field-error";

const CHOICES = [
  { value: "answer", icon: MessageCircle, title: "Give an answer", text: "The bot says something." },
  { value: "workflow", icon: Workflow, title: "Start a workflow", text: "Play an alert, switch a scene and more." },
] as const;

type WorkflowChoiceProps = {
  id: string;
  draft: CommandDraft;
  /** The workflows a command can start. */
  startable: CommandWorkflow[];
  error: string | undefined;
  onChange(patch: Partial<CommandDraft>): void;
};

/** What a command does: answer, or start one of the streamer's workflows. */
export function WorkflowChoice({ id, draft: { startsWorkflow, workflowId }, startable, error, onChange }: WorkflowChoiceProps) {
  const picked = startable.find((workflow) => workflow.id === workflowId);
  const options = [
    ...startable.map((workflow) => ({ value: workflow.id, label: workflow.name, detail: workflow.enabled ? undefined : "Off" })),
    { value: NEW_WORKFLOW, label: "A new workflow" },
  ];
  // Without one to pick, it can only be a new one.
  const choose = (choice: string) =>
    onChange({ startsWorkflow: choice === "workflow", workflowId: workflowId ?? (startable.length === 0 ? NEW_WORKFLOW : null) });

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <h3 id={`${id}-does`} className="text-sm font-medium">
          What it does
        </h3>
        <RadioGroup aria-labelledby={`${id}-does`} value={startsWorkflow ? "workflow" : "answer"} onValueChange={choose} className="grid-cols-1 gap-2 sm:grid-cols-2">
          {CHOICES.map(({ value, icon: Icon, title, text }) => (
            <Label
              key={value}
              className="has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5 hover:bg-muted/60 cursor-pointer items-start gap-3 rounded-lg border p-3 leading-snug"
            >
              <Icon className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="block">{title}</span>
                <span className="text-muted-foreground block font-normal">{text}</span>
              </span>
              <RadioGroupItem value={value} className="mt-0.5" />
            </Label>
          ))}
        </RadioGroup>
      </div>
      {startsWorkflow && (
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-workflow`}>Workflow</Label>
          <OptionPicker
            id={`${id}-workflow`}
            className="h-11 md:h-9"
            label="Workflow"
            placeholder="Pick a workflow"
            value={workflowId ?? undefined}
            options={options}
            onChange={(next) => onChange({ workflowId: next })}
          />
          {workflowId === NEW_WORKFLOW && <p className="text-muted-foreground text-sm">Save this first. Then you pick what happens, step by step.</p>}
          {picked && !picked.enabled && (
            <p className="text-sm">
              This workflow is off, so nothing happens yet.{" "}
              {/* In a new tab, so what they typed stays. */}
              <a href={`/dashboard/workflows/${picked.id}`} target="_blank" className="underline underline-offset-4">
                Open it
              </a>
            </p>
          )}
          <FieldError>{error}</FieldError>
        </div>
      )}
    </div>
  );
}
