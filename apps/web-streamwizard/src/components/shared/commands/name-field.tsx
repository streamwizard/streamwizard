"use client";

import { InputGroup, InputGroupAddon, InputGroupInput, Label } from "@repo/ui";
import { FieldError } from "./field-error";

type NameFieldProps = {
  id: string;
  value: string;
  placeholder: string;
  error: string | undefined;
  autoFocus: boolean;
  onChange(name: string): void;
};

/** What people type to use the command. */
export function NameField({ id, value, placeholder, error, autoFocus, onChange }: NameFieldProps) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>Command</Label>
      <InputGroup className="h-11 md:h-9">
        <InputGroupAddon aria-hidden>!</InputGroupAddon>
        <InputGroupInput
          id={id}
          value={value}
          placeholder={placeholder}
          autoComplete="off"
          autoCapitalize="none"
          autoFocus={autoFocus}
          aria-invalid={error !== undefined}
          aria-describedby={error && `${id}-error`}
          // The "!" is in front of the box already.
          onChange={(e) => onChange(e.target.value.replace(/^[!/]+/, ""))}
        />
      </InputGroup>
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </div>
  );
}
