"use client";

import type { Condition, ConditionLeaf, ConditionOp } from "@repo/workflows/conditions/evaluate";
import { listVariables, pickableVariables, type WorkflowVariable } from "@repo/workflows/definition/variables";
import { Button, cn, Input } from "@repo/ui";
import { Plus, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { groupedValueOptions } from "@/lib/workflows/value-groups";
import { type ConditionGroups, fromGroups, toGroups, valuesToCheck } from "./condition-groups";
import { listText, parseList } from "./condition-list";
import { OptionPicker } from "./option-picker";

const YES_NO = [
  { value: "true", label: "Yes" },
  { value: "false", label: "No" },
];

type ConditionFieldProps = {
  value: unknown;
  onChange(value: Condition): void;
};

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

function parseValue(raw: string, op: ConditionOp, type: WorkflowVariable["type"]): ConditionLeaf["value"] {
  if (op === "exists" || op === "not_exists") return undefined;
  if (op === "in" || op === "not_in") return parseList(raw, type);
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
  const ops = OPS_BY_TYPE[type];
  const isList = type !== "boolean" && (leaf.op === "in" || leaf.op === "not_in");
  const needsValue = leaf.op !== "exists" && leaf.op !== "not_exists";
  // A value with fixed choices (a tier) compared one-to-one gets a dropdown, not a text box.
  const fixedChoice = !!variable?.options && (leaf.op === "eq" || leaf.op === "neq");

  return (
    <div className="bg-muted/40 space-y-2 rounded-lg border p-2">
      <div className="flex items-center gap-2">
        <OptionPicker
          className="flex-1"
          value={leaf.field}
          placeholder="Pick a value"
          options={groupedValueOptions(pickableVariables(offered, leaf.field), definition)}
          onChange={(field) => {
            const next = variables.find((v) => v.path === field);
            const op = OPS_BY_TYPE[next?.type ?? "string"][0] ?? "eq";
            onChange({ field, op, value: parseValue("", op, next?.type ?? "string") });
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
          options={ops.map((op) => ({ value: op, label: OP_LABELS[op] }))}
          onChange={(next) => {
            const op = next as ConditionOp;
            onChange({ ...leaf, op, value: parseValue(showValue(leaf.value), op, type) });
          }}
        />
        {needsValue && type === "boolean" && (
          <OptionPicker
            className="w-auto flex-1"
            value={String(leaf.value ?? true)}
            options={YES_NO}
            onChange={(next) => onChange({ ...leaf, value: next === "true" })}
          />
        )}
        {needsValue && fixedChoice && (
          <OptionPicker
            className="w-auto flex-1"
            value={showValue(leaf.value)}
            placeholder="Pick one"
            options={variable?.options ?? []}
            onChange={(next) => onChange({ ...leaf, value: next })}
          />
        )}
        {isList && <ListInput value={leaf.value} type={type} onChange={(value) => onChange({ ...leaf, value })} />}
        {needsValue && !isList && type !== "boolean" && !fixedChoice && (
          <Input
            className="min-w-0 flex-1"
            type={type === "number" ? "number" : "text"}
            value={showValue(leaf.value)}
            onChange={(e) => onChange({ ...leaf, value: parseValue(e.target.value, leaf.op, type) })}
          />
        )}
      </div>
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
  const variables = useMemo(() => listVariables(definition), [definition]);
  const before = useMemo(() => valuesToCheck(definition, selectedId), [definition, selectedId]);
  const groups = toGroups(value);

  if (!groups) {
    return (
      <div className="space-y-2 text-sm">
        <p className="text-muted-foreground">This condition has nested groups the builder can't show yet.</p>
        <Button type="button" variant="outline" size="sm" onClick={() => onChange({ all: [] })}>
          Start over
        </Button>
      </div>
    );
  }

  const update = (next: ConditionGroups) => onChange(fromGroups(next));
  const first = pickableVariables(before)[0];
  const newCheck = (): ConditionLeaf | null => {
    if (!first) return null;
    const op = OPS_BY_TYPE[first.type][0] ?? "eq";
    return { field: first.path, op, value: parseValue("", op, first.type) };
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
