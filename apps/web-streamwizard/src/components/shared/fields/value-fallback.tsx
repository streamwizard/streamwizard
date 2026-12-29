"use client";

import { Input, Label, Popover, PopoverAnchor, PopoverContent } from "@repo/ui";
import { useId, useState } from "react";
import type { OpenValue } from "./template-editor";
import { cleanFallback, MAX_FALLBACK } from "./template-segments";

type ValueFallbackProps = {
  value: OpenValue;
  onChange(fallback: string): void;
  /** `back` when the streamer is done here (Enter, Escape), not when they tapped something else. */
  onClose(back: boolean): void;
};

/** One box under a tapped value: what to say when it's empty. Saved while typing. */
export function ValueFallback({ value, onChange, onClose }: ValueFallbackProps) {
  const id = useId();
  const [text, setText] = useState(value.fallback);
  return (
    <Popover open onOpenChange={(open) => !open && onClose(false)}>
      <PopoverAnchor virtualRef={{ current: value.chip }} />
      <PopoverContent className="w-64 space-y-2 p-3" align="start" collisionPadding={8} onEscapeKeyDown={() => onClose(true)} onCloseAutoFocus={(e) => e.preventDefault()}>
        <Label htmlFor={id}>If it&apos;s empty, say</Label>
        <Input
          id={id}
          value={text}
          placeholder="Nothing"
          maxLength={MAX_FALLBACK}
          onChange={(e) => {
            const next = cleanFallback(e.target.value);
            setText(next);
            onChange(next);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            onClose(true);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
