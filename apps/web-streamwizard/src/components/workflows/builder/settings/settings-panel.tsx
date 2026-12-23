"use client";

import { getStep } from "@repo/workflows/catalog/registry";
import { type FieldDef, fieldDefault, isFieldShown } from "@repo/workflows/catalog/types";
import { Button, Collapsible, CollapsibleContent, CollapsibleTrigger, Input, Label } from "@repo/ui";
import { stepNeighbours } from "@repo/workflows/definition/edit";
import { canFail } from "@repo/workflows/definition/graph";
import { STEP_LABEL_MAX } from "@repo/workflows/definition/schema";
import { fieldNote } from "@/lib/workflows/field-note";
import { ArrowDown, ArrowLeft, ArrowUp, ChevronDown, Info, Trash2 } from "lucide-react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { StepIcon } from "../../step-icon";
import { useBuilderStatus } from "../builder-status";
import { removeStepWithUndo } from "../remove-step";
import { FieldInput } from "./field-input";
import { IfFailsField } from "./if-fails-field";
import { TimeZoneField } from "./time-zone-field";

function withValue(config: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> {
  const next = { ...config };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}

/** The side panel for the selected step: its settings, what's wrong with it, and remove. */
export function SettingsPanel() {
  const selectedId = useWorkflowBuilderStore((s) => s.selectedId);
  const node = useWorkflowBuilderStore((s) => s.definition.nodes.find((n) => n.id === s.selectedId));
  const select = useWorkflowBuilderStore((s) => s.select);
  const setConfig = useWorkflowBuilderStore((s) => s.setConfig);
  const rename = useWorkflowBuilderStore((s) => s.rename);
  const openDetails = useWorkflowBuilderStore((s) => s.openDetails);
  const openPicker = useWorkflowBuilderStore((s) => s.openPicker);
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const move = useWorkflowBuilderStore((s) => s.move);
  const { issuesByNode } = useBuilderStatus();

  if (!selectedId || !node) return null;
  const step = getStep(node.type);
  const config = node.config ?? {};
  const issues = issuesByNode.get(node.id) ?? [];
  const isTrigger = step?.kind === "trigger";
  const { up, down } = stepNeighbours(definition, node.id);

  const renderField = (field: FieldDef) => {
    const id = `${node.id}-${field.key}`;
    // An unset choice or switch shows what the step will use, the way the saved step gets it.
    const fallback = fieldDefault(step, field.key);
    const value = config[field.key] ?? (field.input === "select" || field.input === "boolean" ? fallback : undefined);
    const note = fieldNote(definition, node.type, field.key, value);
    // An empty number box shows what it counts as.
    const drawn = typeof fallback === "number" && !field.placeholder ? { ...field, placeholder: String(fallback) } : field;
    return (
      <div key={field.key} className="space-y-1.5">
        <Label id={`${id}-label`} htmlFor={id} data-record="true">
          {field.label}
        </Label>
        <FieldInput id={id} field={drawn} value={value} onChange={(next) => setConfig(node.id, withValue(config, field.key, next))} />
        {field.help && (
          <p className="text-muted-foreground text-xs" data-record="true">
            {field.help}
          </p>
        )}
        {note && (
          <p className="text-xs text-amber-600" data-record="true">
            {note}
          </p>
        )}
      </div>
    );
  };

  const fields = (step?.fields ?? []).filter((field) => isFieldShown(field, config, step) || issues.some((issue) => issue.field === field.key));
  const basic = fields.filter((f) => !f.advanced);
  const advanced = fields.filter((f) => f.advanced);
  const mayFail = canFail(step);
  const advancedIssue = advanced.some((f) => issues.some((issue) => issue.field === f.key));

  return (
    // One panel per step: text typed for one step and a Twitch answer still on its way never reach the next.
    <aside key={node.id} className="bg-card flex h-full w-full flex-col border-l md:w-[360px]">
      <Button type="button" variant="ghost" size="sm" className="text-muted-foreground m-2 mb-0 self-start" onClick={() => select(null)}>
        <ArrowLeft className="h-4 w-4" />
        {/* On a phone or tablet this leads to the canvas, not to the list. */}
        <span className="lg:hidden">Back</span>
        <span className="hidden lg:inline">All steps</span>
      </Button>
      <div className="flex items-start gap-3 border-b p-4">
        <div className="bg-muted flex h-9 w-9 shrink-0 items-center justify-center rounded-lg">
          <StepIcon name={step?.icon ?? ""} className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="font-medium" data-record="true">
            {step?.label ?? "Unknown step"}
          </p>
          {step?.help && (
            <p className="text-muted-foreground text-xs" data-record="true">
              {step.help}
            </p>
          )}
        </div>
        <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => openDetails(node.id)}>
          <Info className="h-4 w-4" /> Details
        </Button>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto p-4">
        {issues.length > 0 && (
          <ul className="space-y-1 rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-sm text-red-600">
            {issues.map((issue) => (
              <li key={issue.message}>{issue.message}</li>
            ))}
          </ul>
        )}
        <div className="space-y-1.5">
          <Label htmlFor={`${node.id}-name`} data-record="true">
            Name
          </Label>
          <Input
            id={`${node.id}-name`}
            value={node.label ?? ""}
            maxLength={STEP_LABEL_MAX}
            placeholder={step?.label ?? "Name this step"}
            onChange={(e) => rename(node.id, e.target.value)}
          />
          <p className="text-muted-foreground text-xs" data-record="true">
            Optional. Shows on the card and in the @ value list.
          </p>
        </div>
        {basic.map(renderField)}
        {isTrigger && !step?.fields.some((f) => f.input === "schedule") && <TimeZoneField id={`${node.id}-timezone`} />}
        {basic.length === 0 && advanced.length === 0 && !isTrigger && (
          <p className="text-muted-foreground text-sm">This step has nothing to set.</p>
        )}
        {(advanced.length > 0 || mayFail) && (
          <Collapsible defaultOpen={advancedIssue || node.ifFails !== undefined}>
            <CollapsibleTrigger className="text-muted-foreground flex items-center gap-1 text-sm">
              <ChevronDown className="h-4 w-4" /> More options
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-4 space-y-5">
              {advanced.map(renderField)}
              {mayFail && <IfFailsField node={node} />}
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>

      <div className="space-y-2 border-t p-4">
        {(up || down) && (
          <div className="grid grid-cols-2 gap-2">
            <Button type="button" variant="outline" disabled={!up} onClick={() => up && move(node.id, up)}>
              <ArrowUp className="h-4 w-4" /> Move up
            </Button>
            <Button type="button" variant="outline" disabled={!down} onClick={() => down && move(node.id, down)}>
              <ArrowDown className="h-4 w-4" /> Move down
            </Button>
          </div>
        )}
        {isTrigger ? (
          <Button type="button" variant="outline" className="w-full" onClick={() => openPicker({ mode: "trigger" })}>
            Change what starts it
          </Button>
        ) : (
          <Button type="button" variant="ghost" className="w-full text-red-600" onClick={() => removeStepWithUndo(node.id)}>
            <Trash2 className="h-4 w-4" /> Remove this step
          </Button>
        )}
      </div>
    </aside>
  );
}
