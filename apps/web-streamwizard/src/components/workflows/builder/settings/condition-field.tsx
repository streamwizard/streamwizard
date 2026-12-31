"use client";

import type { Condition, ConditionLeaf, ConditionOp } from "@repo/workflows/conditions/evaluate";
import { opLabel } from "@repo/workflows/conditions/labels";
import { listVariables, pickableVariables, type WorkflowVariable } from "@repo/workflows/definition/variables";
import { Button, cn, Input } from "@repo/ui";
import { Plus, X } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { groupedValueOptions } from "@/lib/workflows/value-groups";
import { ChoiceList } from "./choice-list";
import { asChoice, CHOICE_OPS, choicesForOp, pickedValues, YES_NO } from "./condition-choices";
import { type ConditionGroups, fromGroups, toGroups, valuesToCheck } from "./condition-groups";
import { listText, parseList } from "./condition-list";
import { DiscordListField } from "./discord-pickers";
import { OptionPicker } from "@/components/shared/fields/option-picker";
import { parseValue, showValue } from "./condition-value";
import { useBuilderOptions } from "../builder-options";

type ConditionFieldProps = {
  value: unknown;
  onChange(value: Condition): void;
};

const OPS_BY_TYPE: Record<WorkflowVariable["type"], ConditionOp[]> = {
  string: ["eq", "neq", "contains", "not_contains", "starts_with", "ends_with", "in", "not_in", "exists", "not_exists"],
  number: ["eq", "neq", "gt", "gte", "lt", "lte", "exists", "not_exists"],
  boolean: ["eq", "neq"],
};

const OPS_BY_FORMAT: Record<NonNullable<WorkflowVariable["format"]>, ConditionOp[]> = {
  time: ["gte", "lt", "gt", "lte", "eq", "neq"],
  roles: ["contains", "not_contains"],
};

function opOptions(variable: WorkflowVariable | undefined): { value: ConditionOp; label: string }[] {
  const ops = variable?.format ? OPS_BY_FORMAT[variable.format] : variable?.options ? CHOICE_OPS : OPS_BY_TYPE[variable?.type ?? "string"];
  return ops.map((op) => ({ value: op, label: opLabel(op, variable) }));
}

/** A new check on a value: its first way to compare, nothing to compare with yet. */
function startCheck(field: string, variable: WorkflowVariable | undefined): ConditionLeaf {
  const op = opOptions(variable)[0]?.value ?? "eq";
  return { field, op, value: parseValue("", op, variable?.type ?? "string") };
}

function LeafRow({
  leaf,
  variables,
  before,
  onChange,
  onRemove,
}: {
  leaf: ConditionLeaf;
  /** Every value in the workflow, to name the chosen one wherever it comes from. */
  variables: WorkflowVariable[];
  /** The values this check can read: the trigger's and those of the steps before it. */
  before: WorkflowVariable[];
  onChange(leaf: ConditionLeaf): void;
  onRemove(): void;
}) {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  // The chosen value stays listed, also when it isn't available here anymore.
  const offered = useMemo(() => {
    const current = variables.find((v) => v.path === leaf.field);
    return current && !before.some((v) => v.path === current.path) ? [...before, current] : before;
  }, [before, variables, leaf.field]);
  const variable = variables.find((v) => v.path === leaf.field);
  const type = variable?.type ?? "string";
  // A check from before a value had its own words keeps the one it has.
  const offeredOps = opOptions(variable);
  const ops = offeredOps.some((o) => o.value === leaf.op) ? offeredOps : [...offeredOps, { value: leaf.op, label: opLabel(leaf.op, variable) }];
  const isList = type !== "boolean" && (leaf.op === "in" || leaf.op === "not_in");
  const isRoles = variable?.format === "roles";
  const fieldId = useId();
  const needsValue = leaf.op !== "exists" && leaf.op !== "not_exists";
  // A value with fixed choices (a tier) is picked, not typed. An older check that searches in it keeps its text box.
  const choices = variable?.options && CHOICE_OPS.includes(leaf.op) ? variable.options : undefined;
  const [picked] = choices && !isList ? pickedValues(leaf.value, choices).map((v) => asChoice(v, choices)) : [];

  return (
    <div className="bg-muted/40 space-y-2 rounded-lg border p-2">
      <div className="flex items-center gap-2">
        <OptionPicker
          className="flex-1"
          value={leaf.field}
          placeholder="Pick a value"
          label="Value to check"
          options={groupedValueOptions(pickableVariables(offered, leaf.field), definition)}
          onChange={(field) => {
            onChange(startCheck(field, variables.find((v) => v.path === field)));
          }}
        />
        <Button type="button" variant="ghost" size="icon" onClick={onRemove} aria-label="Remove this check">
          <X className="h-4 w-4" />
        </Button>
      </div>
      <div className="flex gap-2">
        <OptionPicker
          className="w-auto flex-1"
          value={leaf.op}
          options={ops}
          label="How to compare"
          onChange={(next) => {
            const op = next as ConditionOp;
            onChange({ ...leaf, op, value: variable?.options ? choicesForOp(leaf.value, op, variable.options) : parseValue(showValue(leaf.value), op, type) });
          }}
        />
        {needsValue && type === "boolean" && (
          <OptionPicker
            className="w-auto flex-1"
            value={String(leaf.value ?? "")}
            options={YES_NO}
            label="Compare with"
            onChange={(next) => onChange({ ...leaf, value: next === "true" })}
          />
        )}
        {needsValue && !isList && choices && (
          <OptionPicker
            className="w-auto flex-1"
            value={picked?.value}
            placeholder="Pick one"
            label="Compare with"
            options={picked && !choices.some((choice) => choice.value === picked.value) ? [...choices, picked] : choices}
            onChange={(next) => onChange({ ...leaf, value: next })}
          />
        )}
        {isList && !choices && <ListInput value={leaf.value} type={type} onChange={(value) => onChange({ ...leaf, value })} />}
        {needsValue && !isList && type !== "boolean" && !choices && !isRoles && (
          <Input
            className="min-w-0 flex-1"
            type={type === "number" ? "number" : variable?.format === "time" ? "time" : "text"}
            aria-label="Compare with"
            value={showValue(leaf.value)}
            onChange={(e) => onChange({ ...leaf, value: parseValue(e.target.value, leaf.op, type) })}
          />
        )}
      </div>
      {isRoles && <DiscordListField id={fieldId} kind="role" value={showValue(leaf.value)} hasIssue={false} onChange={(role) => onChange({ ...leaf, value: role })} />}
      {isList && choices && <ChoiceList value={leaf.value} choices={choices} onChange={(value) => onChange({ ...leaf, value })} />}
    </div>
  );
}

/** The box for "is one of": keeps the text as typed and stores the values in it. */
function ListInput({ value, type, onChange }: { value: ConditionLeaf["value"]; type: WorkflowVariable["type"]; onChange(value: ConditionLeaf["value"]): void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      className="min-w-0 flex-1"
      value={listText(draft, value, type)}
      placeholder="a, b, c"
      aria-label="Compare with, separated by commas"
      onChange={(e) => {
        setDraft(e.target.value);
        onChange(parseList(e.target.value, type));
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

/**
 * "Continue down Yes when…" and each path's checks: groups of checks that
 * must all hold (AND), where one group holding is enough (OR).
 */
export function ConditionField({ value, onChange }: ConditionFieldProps) {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const selectedId = useWorkflowBuilderStore((s) => s.selectedId);
  const { values } = useBuilderOptions();
  const variables = useMemo(() => listVariables(definition, values), [definition, values]);
  const before = useMemo(() => valuesToCheck(definition, selectedId, values), [definition, selectedId, values]);
  const groups = toGroups(value);

  if (!groups) {
    return (
      <div className="space-y-2 text-sm">
        <p className="text-muted-foreground">This condition has nested groups the builder can&apos;t show yet.</p>
        <Button type="button" variant="outline" size="sm" onClick={() => onChange({ all: [] })}>
          Start over
        </Button>
      </div>
    );
  }

  const update = (next: ConditionGroups) => onChange(fromGroups(next));
  const first = pickableVariables(before)[0];
  const newCheck = (): ConditionLeaf | null => {
    return first ? startCheck(first.path, first) : null;
  };
  const setGroup = (index: number, checks: ConditionLeaf[]) =>
    // A group emptied by removing its last check goes, unless it's the only one.
    update(checks.length === 0 && groups.length > 1 ? groups.filter((_, i) => i !== index) : groups.map((g, i) => (i === index ? checks : g)));

  return (
    <div className="space-y-2">
      {groups.map((checks, groupIndex) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: groups have no id and only change in place or get removed.
        <div key={groupIndex} className="space-y-2">
          {groupIndex > 0 && <p className="text-muted-foreground text-center text-xs font-medium tracking-wide">OR</p>}
          <div className={cn("space-y-2", groups.length > 1 && "rounded-lg border border-dashed p-2")}>
            {checks.map((leaf, index) => (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: checks have no id and only change in place or get removed.
                key={index}
                className="space-y-2"
              >
                {index > 0 && <p className="text-muted-foreground text-xs font-medium tracking-wide">AND</p>}
                <LeafRow
                  leaf={leaf}
                  variables={variables}
                  before={before}
                  onChange={(next) => setGroup(groupIndex, checks.map((l, i) => (i === index ? next : l)))}
                  onRemove={() => setGroup(groupIndex, checks.filter((_, i) => i !== index))}
                />
              </div>
            ))}
            {first && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  const check = newCheck();
                  if (check) setGroup(groupIndex, [...checks, check]);
                }}
              >
                <Plus className="h-3.5 w-3.5" /> {checks.length === 0 ? "Add a check" : "And"}
              </Button>
            )}
          </div>
        </div>
      ))}
      {first && groups.some((g) => g.length > 0) && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            const check = newCheck();
            if (check) update([...groups, [check]]);
          }}
        >
          <Plus className="h-3.5 w-3.5" /> Or
        </Button>
      )}
    </div>
  );
}
