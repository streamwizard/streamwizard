"use client";

import { useId } from "react";
import { cn } from "../../lib/utils";
import { Label } from "../ui/label";
import { NativeSelect, NativeSelectOption } from "../ui/native-select";

interface PickFieldProps {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  placeholder: string;
  /** Shown when it points at something that isn't among the options. */
  gone: string;
  hint?: string;
  onChange: (value: string) => void;
}

/** Picks one of a few things by name. */
export function PickField({ label, value, options, placeholder, gone, hint, onChange }: PickFieldProps) {
  const id = useId();
  const known = options.some((option) => option.value === value);
  const lost = value !== "" && !known;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      <NativeSelect
        id={id}
        value={known ? value : ""}
        onChange={(e) => onChange(e.target.value)}
        disabled={options.length === 0}
        aria-invalid={lost || undefined}
        aria-describedby={lost || hint ? `${id}-hint` : undefined}
        size="sm"
      >
        {!known && <NativeSelectOption value="">{placeholder}</NativeSelectOption>}
        {options.map((option) => (
          <NativeSelectOption key={option.value} value={option.value}>
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {(lost || hint) && (
        <p id={`${id}-hint`} className={cn("text-xs", lost ? "text-destructive" : "text-muted-foreground")}>
          {lost ? gone : hint}
        </p>
      )}
    </div>
  );
}
