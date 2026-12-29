"use client";

import { Button, Input } from "@repo/ui";
import { listVariables, numberVariables, variablesBefore } from "@repo/workflows/definition/variables";
import { AtSign, Hash, Minus, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { groupedValueOptions } from "@/lib/workflows/value-groups";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { useBuilderOptions } from "../builder-options";
import { stepNumber, typedNumber } from "./number-step";
import { OptionPicker } from "@/components/shared/fields/option-picker";
import { singleValuePath, valueToken } from "@/components/shared/fields/template-segments";

type OneNumberFieldProps = {
  id: string;
  value: string;
  placeholder?: string;
  /** How low the minus button goes. A lower number can still be typed. */
  min?: number;
  onChange(value: string): void;
};

/** One number: typed or counted with the buttons, or a value that gives it when the step runs, like the viewer count. */
export function OneNumberField({ id, value, placeholder, min = 0, onChange }: OneNumberFieldProps) {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const selectedId = useWorkflowBuilderStore((s) => s.selectedId);
  const { values } = useBuilderOptions();
  const path = singleValuePath(value);
  const options = useMemo(() => {
    const usable = selectedId ? variablesBefore(definition, selectedId, values) : listVariables(definition, values);
    return groupedValueOptions(numberVariables(usable, path ?? undefined), definition);
  }, [definition, selectedId, values, path]);
  const [picking, setPicking] = useState(false);

  if (picking || path !== null) {
    return (
      <div className="space-y-1.5">
        <OptionPicker
          id={id}
          value={path ?? ""}
          options={options}
          placeholder={path === null ? "Pick a value" : "This value is gone, pick another"}
          onChange={(next) => onChange(valueToken(next))}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setPicking(false);
            if (path !== null) onChange(String(min));
          }}
        >
          <Hash className="h-3.5 w-3.5" /> Type a number
        </Button>
      </div>
    );
  }

  const number = typedNumber(value);
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="shrink-0"
          aria-label="One less"
          disabled={number !== null && number <= min}
          onClick={() => onChange(stepNumber(value, -1, min))}
        >
          <Minus className="h-4 w-4" />
        </Button>
        <Input
          id={id}
          type="number"
          step="any"
          inputMode="decimal"
          value={number === null ? "" : value}
          placeholder={placeholder}
          aria-invalid={number === null}
          // The browser's own small arrows go: the buttons do that.
          className="max-w-28 min-w-20 flex-1 text-center [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          // "1e5" counts as a number to the browser, and is only ever a typo here.
          onKeyDown={(e) => {
            if (["e", "E", "+"].includes(e.key) && !e.ctrlKey && !e.metaKey) e.preventDefault();
          }}
          // Scrolling the panel with the mouse on the box must not change the number.
          onWheel={(e) => e.currentTarget.blur()}
          onChange={(e) => onChange(e.target.value)}
        />
        <Button type="button" variant="outline" size="icon" className="shrink-0" aria-label="One more" onClick={() => onChange(stepNumber(value, 1, min))}>
          <Plus className="h-4 w-4" />
        </Button>
        {/* Looks like "Insert value" under a text box: the same thing, for a number. */}
        {options.length > 0 && (
          <Button type="button" variant="outline" className="ml-auto" onClick={() => setPicking(true)}>
            <AtSign className="h-3.5 w-3.5" /> Use a value
          </Button>
        )}
      </div>
      {number === null && <p className="text-destructive text-xs">Type a number, like {placeholder ?? "5"}.</p>}
    </div>
  );
}
