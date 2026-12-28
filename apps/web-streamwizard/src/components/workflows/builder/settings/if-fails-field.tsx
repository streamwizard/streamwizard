"use client";

import { Label } from "@repo/ui";
import type { IfFails } from "@repo/workflows/definition/edit";
import type { WorkflowNode } from "@repo/workflows/definition/schema";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { OptionPicker } from "@/components/shared/fields/option-picker";

const CHOICES: { value: IfFails; label: string; help: string }[] = [
  { value: "stop", label: "Stop the workflow", help: "The steps after it don't run." },
  {
    value: "go_on",
    label: "Go on with the next step",
    help: "Later steps that need a value from this one are skipped, unless you picked what to say when it's empty.",
  },
  { value: "other_way", label: "Go another way", help: "Add the steps for that under \"It didn't work\". Also used when this step is skipped." },
];

/** What the run does when this step fails: every step that does something outside the workflow has it. */
export function IfFailsField({ node }: { node: WorkflowNode }) {
  const setIfFails = useWorkflowBuilderStore((s) => s.setIfFails);
  const id = `${node.id}-if-fails`;
  const picked = node.ifFails ?? "stop";
  return (
    <div className="space-y-1.5">
      <Label id={`${id}-label`} htmlFor={id} data-record="true">
        If this step fails
      </Label>
      <OptionPicker
        id={id}
        value={picked}
        options={CHOICES}
        onChange={(next) => {
          const choice = CHOICES.find((c) => c.value === next);
          if (choice) setIfFails(node.id, choice.value);
        }}
      />
      <p className="text-muted-foreground text-xs" data-record="true">
        {CHOICES.find((c) => c.value === picked)?.help}
      </p>
    </div>
  );
}
