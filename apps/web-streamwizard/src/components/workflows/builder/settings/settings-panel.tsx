"use client";

import { getStep } from "@repo/workflows/catalog/registry";
import { type FieldDef, isFieldShown, type StepDef } from "@repo/workflows/catalog/types";
import { Button, Collapsible, CollapsibleContent, CollapsibleTrigger, Input, Label } from "@repo/ui";
import { STEP_LABEL_MAX } from "@repo/workflows/definition/schema";
import { ArrowLeft, ChevronDown, Info, Trash2 } from "lucide-react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { StepIcon } from "../../step-icon";
import { useBuilderStatus } from "../builder-status";
import { removeStepWithUndo } from "../remove-step";
import { FieldInput } from "./field-input";
import { TimeZoneField } from "./time-zone-field";

function withValue(config: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> {
  const next = { ...config };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}

type FieldSchema = { safeParse(value: unknown): { success: boolean; data?: unknown } };

/** What the step's schema fills in for a field left unset ("90 days"), or undefined when it has no default. */
function fieldDefault(step: StepDef | undefined, key: string): unknown {
  const shape = (step?.config as { shape?: Record<string, FieldSchema> } | undefined)?.shape;
  const parsed = shape?.[key]?.safeParse(undefined);
  return parsed?.success ? parsed.data : undefined;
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
  const { issuesByNode } = useBuilderStatus();

  if (!selectedId || !node) return null;
  const step = getStep(node.type);
  const config = node.config ?? {};
  const issues = issuesByNode.get(node.id) ?? [];
  const isTrigger = step?.kind === "trigger";

  const renderField = (field: FieldDef) => {
    const id = `${node.id}-${field.key}`;
    // An unset choice shows what the step will use, the way the saved step gets it.
    const value = config[field.key] ?? (field.input === "select" ? fieldDefault(step, field.key) : undefined);
    return (
      <div key={field.key} className="space-y-1.5">
        <Label htmlFor={id} data-record="true">
          {field.label}
        </Label>
        <FieldInput id={id} field={field} value={value} onChange={(next) => setConfig(node.id, withValue(config, field.key, next))} />
        {field.help && (
          <p className="text-muted-foreground text-xs" data-record="true">
            {field.help}
          </p>
        )}
      </div>
    );
  };

  const fields = (step?.fields ?? []).filter((field) => isFieldShown(field, config));
  const basic = fields.filter((f) => !f.advanced);
  const advanced = fields.filter((f) => f.advanced);

  return (
    // One panel per step: text typed for one step and a Twitch answer still on its way never reach the next.
    <aside key={node.id} className="bg-card flex h-full w-full flex-col border-l md:w-[360px]">
      <Button type="button" variant="ghost" size="sm" className="text-muted-foreground m-2 mb-0 self-start" onClick={() => select(null)}>
        <ArrowLeft className="h-4 w-4" />
        {/* On a phone this leads to the canvas, not to the list. */}
        <span className="md:hidden">Back</span>
        <span className="hidden md:inline">All steps</span>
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
              <li key={issue}>{issue}</li>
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
        {advanced.length > 0 && (
          <Collapsible>
            <CollapsibleTrigger className="text-muted-foreground flex items-center gap-1 text-sm">
              <ChevronDown className="h-4 w-4" /> More options
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-4 space-y-5">{advanced.map(renderField)}</CollapsibleContent>
          </Collapsible>
        )}
      </div>

      <div className="border-t p-4">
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
