"use client";

import type { Condition, ConditionLeaf, ConditionOp } from "@repo/workflows/conditions/evaluate";
import { listVariables, type WorkflowVariable } from "@repo/workflows/definition/variables";
import { Button, Input, NativeSelect, NativeSelectOption } from "@repo/ui";
import { Plus, X } from "lucide-react";
import { useMemo } from "react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";

type ConditionFieldProps = {
  value: unknown;
  onChange(value: Condition): void;
};

type Rule = { mode: "all" | "any"; leaves: ConditionLeaf[] };

const OP_LABELS: Record<ConditionOp, string> = {
  eq: "is",
  neq: "is not",
  gt: "is more than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  contains: "contains",
  not_contains: "doesn't contain",
  starts_with: "starts with",
  ends_with: "ends with",
  in: "is one of",
  not_in: "is none of",
  exists: "has a value",
  not_exists: "is empty",
};

const OPS_BY_TYPE: Record<WorkflowVariable["type"], ConditionOp[]> = {
  string: ["eq", "neq", "contains", "not_contains", "starts_with", "ends_with", "in", "not_in", "exists", "not_exists"],
  number: ["eq", "neq", "gt", "gte", "lt", "lte", "exists", "not_exists"],
  boolean: ["eq", "neq"],
};

function isLeaf(condition: Condition): condition is ConditionLeaf {
  return "field" in condition;
}

/** The panel edits a flat "all of" or "any of" list. Null when the stored condition is deeper than that. */
function toRule(value: unknown): Rule | null {
  if (!value || typeof value !== "object") return { mode: "all", leaves: [] };
  const condition = value as Condition;
  if (isLeaf(condition)) return { mode: "all", leaves: [condition] };
  if ("all" in condition && condition.all.every(isLeaf)) return { mode: "all", leaves: condition.all as ConditionLeaf[] };
  if ("any" in condition && condition.any.every(isLeaf)) return { mode: "any", leaves: condition.any as ConditionLeaf[] };
  return null;
}

function fromRule(rule: Rule): Condition {
  return rule.mode === "all" ? { all: rule.leaves } : { any: rule.leaves };
}

function parseValue(raw: string, op: ConditionOp, type: WorkflowVariable["type"]): ConditionLeaf["value"] {
  if (op === "exists" || op === "not_exists") return undefined;
  if (op === "in" || op === "not_in") {
    const items = raw.split(",").map((part) => part.trim()).filter(Boolean);
    return type === "number" ? items.map(Number).filter(Number.isFinite) : items;
  }
  if (type === "number") return raw === "" ? 0 : Number(raw);
  if (type === "boolean") return raw === "true";
  return raw;
}

function showValue(value: ConditionLeaf["value"]): string {
  if (value === undefined) return "";
  return Array.isArray(value) ? value.join(", ") : String(value);
}

function LeafRow({
  leaf,
  variables,
  onChange,
  onRemove,
}: {
  leaf: ConditionLeaf;
  variables: WorkflowVariable[];
  onChange(leaf: ConditionLeaf): void;
  onRemove(): void;
}) {
  const variable = variables.find((v) => v.path === leaf.field);
  const type = variable?.type ?? "string";
  const ops = OPS_BY_TYPE[type];
  const needsValue = leaf.op !== "exists" && leaf.op !== "not_exists";

  return (
    <div className="bg-muted/40 space-y-2 rounded-lg border p-2">
      <div className="flex items-center gap-2">
        <NativeSelect
          className="min-w-0 flex-1"
          value={leaf.field}
          onChange={(e) => {
            const next = variables.find((v) => v.path === e.target.value);
            const op = OPS_BY_TYPE[next?.type ?? "string"][0] ?? "eq";
            onChange({ field: e.target.value, op, value: parseValue("", op, next?.type ?? "string") });
          }}
        >
          {!variable && <NativeSelectOption value={leaf.field}>Pick a value</NativeSelectOption>}
          {variables.map((v) => (
            <NativeSelectOption key={v.path} value={v.path}>
              {v.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <Button type="button" variant="ghost" size="icon" onClick={onRemove} aria-label="Remove this check">
          <X className="h-4 w-4" />
        </Button>
      </div>
      <div className="flex gap-2">
        <NativeSelect
          value={leaf.op}
          onChange={(e) => {
            const op = e.target.value as ConditionOp;
            onChange({ ...leaf, op, value: parseValue(showValue(leaf.value), op, type) });
          }}
        >
          {ops.map((op) => (
            <NativeSelectOption key={op} value={op}>
              {OP_LABELS[op]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {needsValue && type === "boolean" && (
          <NativeSelect value={String(leaf.value ?? true)} onChange={(e) => onChange({ ...leaf, value: e.target.value === "true" })}>
            <NativeSelectOption value="true">Yes</NativeSelectOption>
            <NativeSelectOption value="false">No</NativeSelectOption>
          </NativeSelect>
        )}
        {needsValue && type !== "boolean" && (
          <Input
            className="min-w-0 flex-1"
            type={type === "number" && leaf.op !== "in" && leaf.op !== "not_in" ? "number" : "text"}
            value={showValue(leaf.value)}
            placeholder={leaf.op === "in" || leaf.op === "not_in" ? "a, b, c" : undefined}
            onChange={(e) => onChange({ ...leaf, value: parseValue(e.target.value, leaf.op, type) })}
          />
        )}
      </div>
    </div>
  );
}

/** "Continue down Yes when…": a list of checks that must all (or any) be true. */
export function ConditionField({ value, onChange }: ConditionFieldProps) {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const variables = useMemo(() => listVariables(definition), [definition]);
  const rule = toRule(value);

  if (!rule) {
    return (
      <div className="space-y-2 text-sm">
        <p className="text-muted-foreground">This condition has nested groups the builder can't show yet.</p>
        <Button type="button" variant="outline" size="sm" onClick={() => onChange({ all: [] })}>
          Start over
        </Button>
      </div>
    );
  }

  const update = (next: Rule) => onChange(fromRule(next));
  const first = variables[0];

  return (
    <div className="space-y-2">
      {rule.leaves.length > 1 && (
        <NativeSelect value={rule.mode} onChange={(e) => update({ ...rule, mode: e.target.value as Rule["mode"] })}>
          <NativeSelectOption value="all">All of these are true</NativeSelectOption>
          <NativeSelectOption value="any">Any of these is true</NativeSelectOption>
        </NativeSelect>
      )}
      {rule.leaves.map((leaf, index) => (
        <LeafRow
          // biome-ignore lint/suspicious/noArrayIndexKey: checks have no id and only change in place or get removed.
          key={index}
          leaf={leaf}
          variables={variables}
          onChange={(next) => update({ ...rule, leaves: rule.leaves.map((l, i) => (i === index ? next : l)) })}
          onRemove={() => update({ ...rule, leaves: rule.leaves.filter((_, i) => i !== index) })}
        />
      ))}
      {first && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            const op = OPS_BY_TYPE[first.type][0] ?? "eq";
            update({ ...rule, leaves: [...rule.leaves, { field: first.path, op, value: parseValue("", op, first.type) }] });
          }}
        >
          <Plus className="h-3.5 w-3.5" /> Add a check
        </Button>
      )}
    </div>
  );
}
