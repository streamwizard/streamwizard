"use client";

import { Label } from "@repo/ui";
import type { WorkflowNode } from "@repo/workflows/definition/schema";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { OptionPicker } from "./option-picker";

const OPTIONS = [
  { value: "stop", label: "Stop the workflow" },
  { value: "go_on", label: "Go on with the next step" },
];

/** What the run does when this step fails: every step that does something outside the workflow has it. */
export function IfFailsField({ node }: { node: WorkflowNode }) {
  const setIfFails = useWorkflowBuilderStore((s) => s.setIfFails);
  const id = `${node.id}-if-fails`;
  return (
    <div className="space-y-1.5">
      <Label id={`${id}-label`} htmlFor={id} data-record="true">
        If this step fails
      </Label>
      <OptionPicker id={id} value={node.ifFails ?? "stop"} options={OPTIONS} onChange={(next) => setIfFails(node.id, next === "go_on")} />
      <p className="text-muted-foreground text-xs" data-record="true">
        {node.ifFails ? "Later steps that need a value from this one are skipped, unless you picked what to say when it's empty." : "The steps after it don't run."}
      </p>
    </div>
  );
}
