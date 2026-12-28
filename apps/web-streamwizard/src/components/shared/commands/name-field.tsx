"use client";

import { InputGroup, InputGroupAddon, InputGroupInput, Label } from "@repo/ui";
import { FieldError } from "./field-error";
import type { CommandForm } from "./use-command-form";

/** What people type to use the command. */
export function NameField({ form: { id, draft, errors, isNew, change } }: { form: CommandForm }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={`${id}-name`}>Command</Label>
      <InputGroup className="h-11 md:h-9">
        <InputGroupAddon aria-hidden>!</InputGroupAddon>
        <InputGroupInput
          id={`${id}-name`}
          value={draft.name}
          placeholder={draft.startsWorkflow ? "hype" : "socials"}
          autoComplete="off"
          autoCapitalize="none"
          autoFocus={isNew}
          aria-invalid={errors.name !== undefined}
          aria-describedby={errors.name && `${id}-name-error`}
          // The "!" is in front of the box already.
          onChange={(e) => change({ name: e.target.value.replace(/^[!/]+/, "") })}
        />
      </InputGroup>
      <FieldError id={`${id}-name-error`}>{errors.name}</FieldError>
    </div>
  );
}
