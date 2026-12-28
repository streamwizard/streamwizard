"use client";

import { Input, Label } from "@repo/ui";
import { COMMAND_LIMITS, type CommandSettings } from "@repo/commands/schema";
import { valueName } from "@repo/workflows/catalog/state";
import type { KnownValues } from "@repo/workflows/definition/saved-values";
import { useState } from "react";
import { OptionPicker, type PickerOption } from "@/components/shared/fields/option-picker";
import { NewValueForm } from "@/components/shared/values/new-value-form";

type Counts = CommandSettings["counts"];
const NOTHING = "";

type CountsFieldProps = {
  id: string;
  value: Counts;
  values: KnownValues;
  onChange(value: Counts): void;
  /** A value was made here, so the answer can use it too. */
  onNewValue(key: string): void;
};

/** "Add to a saved value": a !death that counts, without a workflow. */
export function CountsField({ id, value, values, onChange, onNewValue }: CountsFieldProps) {
  const [making, setMaking] = useState(false);
  const picked = value ? `${value.scope}:${value.key}` : NOTHING;
  const options: PickerOption[] = [
    { value: NOTHING, label: "Nothing" },
    ...values.channel.filter(({ type }) => type === "number").map(({ key }) => ({ value: `channel:${key}`, label: valueName(key), group: "For your channel" })),
    ...values.viewer.filter(({ type }) => type === "number").map(({ key, label }) => ({ value: `viewer:${key}`, label: label || valueName(key), group: "For who uses it" })),
  ];
  const pick = (next: string) => {
    const [scope, key] = next.split(":");
    onChange(key && (scope === "channel" || scope === "viewer") ? { scope, key, by: value?.by ?? 1 } : null);
  };

  if (making) {
    return (
      <div className="space-y-3 rounded-lg border p-3">
        <p className="text-sm font-medium">New value to count in</p>
        <NewValueForm
          id={`${id}-new`}
          scope="channel"
          autoFocus
          onlyNumbers
          onCancel={() => setMaking(false)}
          onCreated={(key) => {
            onNewValue(key);
            onChange({ scope: "channel", key, by: 1 });
            setMaking(false);
          }}
        />
      </div>
    );
  }

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
      <div className="space-y-1.5">
        <Label htmlFor={id}>Add to a saved value</Label>
        <OptionPicker
          id={id}
          className="h-11 md:h-9"
          value={picked}
          options={options}
          placeholder={value ? `${valueName(value.key)} (deleted)` : "Nothing"}
          onChange={pick}
          action={{ label: "New value", onSelect: () => setMaking(true) }}
        />
      </div>
      {value && (
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-by`}>How much</Label>
          <Input
            id={`${id}-by`}
            type="number"
            className="h-11 w-24 md:h-9"
            min={-COMMAND_LIMITS.countBy}
            max={COMMAND_LIMITS.countBy}
            // Not controlled: a "-" on its own isn't a number yet.
            defaultValue={value.by}
            onChange={(e) => onChange({ ...value, by: Math.trunc(Number(e.target.value) || 0) })}
          />
        </div>
      )}
    </div>
  );
}
