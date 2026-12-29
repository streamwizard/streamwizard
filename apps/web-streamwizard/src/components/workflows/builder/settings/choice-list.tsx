"use client";

import type { ConditionLeaf } from "@repo/workflows/conditions/evaluate";
import type { WorkflowVariable } from "@repo/workflows/definition/variables";
import { Badge } from "@repo/ui";
import { X } from "lucide-react";
import { asChoice, pickedValues } from "./condition-choices";
import { OptionPicker } from "@/components/shared/fields/option-picker";

type ChoiceListProps = {
  value: ConditionLeaf["value"];
  choices: NonNullable<WorkflowVariable["options"]>;
  onChange(value: ConditionLeaf["value"]): void;
};

/** "Is one of" for a value with fixed choices: the picked ones, and a list to add another. */
export function ChoiceList({ value, choices, onChange }: ChoiceListProps) {
  const picked = pickedValues(value, choices).map((v) => asChoice(v, choices));
  const left = choices.filter((choice) => !picked.some((p) => p.value === choice.value));
  const values = picked.map((p) => p.value);

  return (
    <div className="flex flex-wrap items-center gap-1">
      {picked.map((choice, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: an older list can hold the same value twice.
        <Badge key={index} variant="secondary" className="gap-1">
          {choice.label}
          <button type="button" onClick={() => onChange(values.filter((_, i) => i !== index))} aria-label={`Remove ${choice.label}`}>
            <X className="h-3 w-3" />
          </button>
        </Badge>
      ))}
      {left.length > 0 && (
        <OptionPicker
          className="w-auto flex-1"
          value={undefined}
          placeholder={picked.length > 0 ? "Add another" : "Pick one or more"}
          label="Compare with"
          options={left}
          onChange={(next) => onChange([...values, next])}
        />
      )}
    </div>
  );
}
