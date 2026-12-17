"use client";

import { Button, Input } from "@repo/ui";
import { Plus, X } from "lucide-react";

type ChoicesFieldProps = {
  id: string;
  value: unknown;
  /** How many answers it needs and allows (FieldDef min/max). */
  min: number;
  max: number;
  /** Longest answer Twitch takes. */
  maxLength?: number;
  onChange(value: string[]): void;
};

function asList(value: unknown): string[] {
  return Array.isArray(value) ? value.map((v) => (typeof v === "string" ? v : "")) : [];
}

/** A short list of answers (poll choices, prediction outcomes): a box each, add up to `max`, remove down to `min`. */
export function ChoicesField({ id, value, min, max, maxLength = 25, onChange }: ChoicesFieldProps) {
  const list = asList(value);
  const rows = list.length >= min ? list : [...list, ...Array.from({ length: min - list.length }, () => "")];
  const set = (index: number, text: string) => onChange(rows.map((row, i) => (i === index ? text : row)));

  return (
    <div className="space-y-2">
      {rows.map((row, index) => (
        // Rows have no stable id; the position is the answer's identity, like Twitch's own list.
        // biome-ignore lint/suspicious/noArrayIndexKey: see above.
        <div key={index} className="flex items-center gap-2">
          <Input
            id={index === 0 ? id : `${id}-${index}`}
            value={row}
            maxLength={maxLength}
            placeholder={`Answer ${index + 1}`}
            aria-label={`Answer ${index + 1}`}
            onChange={(e) => set(index, e.target.value)}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0"
            disabled={rows.length <= min}
            aria-label={`Remove answer ${index + 1}`}
            onClick={() => onChange(rows.filter((_, i) => i !== index))}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" disabled={rows.length >= max} onClick={() => onChange([...rows, ""])}>
        <Plus className="h-4 w-4" /> Add an answer
      </Button>
      <p className="text-muted-foreground text-xs" data-record="true">
        {min} to {max} answers, up to {maxLength} characters each.
      </p>
    </div>
  );
}
