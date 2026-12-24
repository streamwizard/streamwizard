"use client";

import { type ReactNode, useRef } from "react";
import { flushSync } from "react-dom";
import { Plus } from "lucide-react";
import { Button, Label, Textarea } from "@repo/ui";
import { placeholderFor, type VariableDefinition } from "@repo/discord-message";

interface VariableTextProps {
  id: string;
  label: string;
  value: string;
  onChange(value: string): void;
  /** What can stand in the text. A button per variable puts it where the cursor is. */
  variables: readonly VariableDefinition[];
  /** In characters. */
  max: number;
  placeholder?: string;
  hint?: ReactNode;
  disabled?: boolean;
}

/** The streamer's own text in a post, with placeholders that the bot fills in. */
export function VariableText({ id, label, value, onChange, variables, max, placeholder, hint, disabled }: VariableTextProps) {
  const box = useRef<HTMLTextAreaElement>(null);
  const nearlyFull = value.length > max * 0.8;

  function insert(key: string) {
    const text = placeholderFor(key);
    const [start, end] = [box.current?.selectionStart ?? value.length, box.current?.selectionEnd ?? value.length];
    const next = value.slice(0, start) + text + value.slice(end);
    if (next.length > max) return;
    // The new text has to be in the box before the cursor can go behind it.
    flushSync(() => onChange(next));
    box.current?.focus();
    box.current?.setSelectionRange(start + text.length, start + text.length);
  }

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Textarea
        ref={box}
        id={id}
        value={value}
        maxLength={max}
        rows={3}
        placeholder={placeholder}
        disabled={disabled}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      <div className="flex flex-wrap items-center gap-1.5">
        {variables.map((variable) => (
          <Button
            key={variable.key}
            type="button"
            variant="outline"
            size="sm"
            className="h-9 px-2.5 text-xs md:h-7"
            disabled={disabled}
            title={`Becomes something like "${variable.sample}"`}
            aria-label={`Add ${variable.label} to the text`}
            onClick={() => insert(variable.key)}
          >
            <Plus aria-hidden className="size-3" />
            {variable.label}
          </Button>
        ))}
        {nearlyFull && (
          <span className="text-muted-foreground ml-auto text-xs tabular-nums">
            {value.length} of {max}
          </span>
        )}
      </div>
      {hint && (
        <p id={`${id}-hint`} className="text-muted-foreground text-xs" data-record="true">
          {hint}
        </p>
      )}
    </div>
  );
}
