"use client";

import { valueName } from "@repo/workflows/catalog/state";
import { channelValuesIn, type ValueKind } from "@repo/workflows/definition/saved-values";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { NewValueForm, type NewValueKind } from "@/components/shared/values/new-value-form";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { useBuilderOptions } from "../builder-options";
import { OptionPicker, type PickerOption } from "@/components/shared/fields/option-picker";

type SavedValueFieldProps = {
  id: string;
  scope: "channel" | "viewer";
  value: string;
  /** Steps that change a value can make a new one right here. */
  canCreate: boolean;
  /** A leaderboard can only list numbers. */
  onlyNumbers: boolean;
  /** With the picked value's kind, when it's known. */
  onChange(value: string, kind?: ValueKind): void;
};

const KIND_OF: Record<NewValueKind, ValueKind> = { number: "number", text: "string", boolean: "boolean" };

/**
 * "Which value": pick a saved value by name, or make one in place. With none
 * yet, a step that can make one opens the form straight away.
 */
export function SavedValueField({ id, scope, value, canCreate, onlyNumbers, onChange }: SavedValueFieldProps) {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const { values } = useBuilderOptions();
  const router = useRouter();
  const [making, setMaking] = useState(false);

  const offered = scope === "channel" ? channelValuesIn(definition, values).map((v) => ({ ...v, label: valueName(v.key) })) : values.viewer;
  const saved: PickerOption[] = offered
    .filter((v) => !onlyNumbers || v.type === "number")
    .map(({ key, label }) => ({ value: key, label: label || valueName(key) }));
  const kindOf = (key: string) => offered.find((v) => v.key === key)?.type;
  // The chosen one stays listed: just made (the page's list is still reloading), or removed since.
  const options = value && !saved.some((option) => option.value === value) ? [...saved, { value, label: valueName(value) }] : saved;

  if (options.length === 0 && !canCreate) {
    return (
      <p className="text-muted-foreground text-sm">
        You don&apos;t have {onlyNumbers ? "one with a number" : "any"} yet. Add the step {scope === "channel" ? "Update a value" : "Update a viewer's value"} first and make one there.
      </p>
    );
  }

  const showForm = canCreate && (making || options.length === 0);
  return (
    <div className="space-y-2">
      {options.length > 0 && (
        <OptionPicker
          id={id}
          value={value}
          placeholder="Pick one"
          options={options}
          action={canCreate ? { label: "Make a new one", onSelect: () => setMaking(true) } : undefined}
          onChange={(next) => {
            setMaking(false);
            onChange(next, kindOf(next));
          }}
        />
      )}
      {showForm && (
        <div className="bg-muted/40 rounded-lg border p-3">
          <NewValueForm
            id={options.length === 0 ? id : `${id}-new`}
            scope={scope}
            autoFocus={making}
            onCancel={options.length > 0 ? () => setMaking(false) : undefined}
            onCreated={(key, kind) => {
              setMaking(false);
              onChange(key, kind ? KIND_OF[kind] : kindOf(key));
              // The lists come from the page; reload them so the new value shows everywhere.
              router.refresh();
            }}
          />
        </div>
      )}
    </div>
  );
}
