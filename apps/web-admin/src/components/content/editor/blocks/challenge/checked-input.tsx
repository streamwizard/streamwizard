"use client";

import { useState, type ComponentProps } from "react";
import { Input } from "@/components/content/editor/lockable";
import type { FieldCheck } from "@/lib/cms/challenge";

type CheckedInputProps = {
  id: string;
  value: string;
  parse: (text: string) => FieldCheck<string>;
  onCommit: (value: string) => void;
} & Omit<ComponentProps<typeof Input>, "id" | "value" | "onChange">;

/**
 * A text field that only hands over values that pass its check. What doesn't
 * pass stays in the field with the reason under it, and the block keeps its
 * last good value, so autosave never sends half a link.
 */
export function CheckedInput({ id, value, parse, onCommit, ...props }: CheckedInputProps) {
  const [draft, setDraft] = useState(value);
  const [committed, setCommitted] = useState(value);
  // Changed from outside (undo, a restored draft): show that instead.
  if (value !== committed) {
    setCommitted(value);
    setDraft(value);
  }
  const check = parse(draft);
  return (
    <div className="space-y-1.5">
      <Input
        id={id}
        value={draft}
        aria-invalid={!check.ok}
        aria-describedby={check.ok ? undefined : `${id}-error`}
        onChange={(event) => {
          setDraft(event.target.value);
          const result = parse(event.target.value);
          if (!result.ok) return;
          setCommitted(result.value);
          onCommit(result.value);
        }}
        {...props}
      />
      {!check.ok && (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {check.error} Not saved until it&apos;s fixed.
        </p>
      )}
    </div>
  );
}
