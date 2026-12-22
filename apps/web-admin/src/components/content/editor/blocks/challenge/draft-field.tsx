"use client";

import { useState, type ChangeEvent, type ComponentProps, type KeyboardEvent } from "react";
import { Input, Textarea } from "@/components/content/editor/lockable";
import { cn } from "@/lib/utils";

// Text fields inside a block's node view. The block's attrs reach the view a
// microtask after updateAttributes, too late for a field bound straight to
// them (React would put the old value back and the caret would jump). So each
// field keeps what's typed, hands it over on every change, and takes the
// block's value again only when it changed from outside (undo, an import).

interface DraftOptions {
  value: string;
  onValueChange: (value: string) => void;
  /** Hand the value over on blur or Enter only, not per keystroke (a category rename). */
  lazy?: boolean;
}

function useDraft<E extends HTMLInputElement | HTMLTextAreaElement>({ value, onValueChange, lazy }: DraftOptions) {
  const [draft, setDraft] = useState(value);
  const [known, setKnown] = useState(value);
  if (value !== known) {
    setKnown(value);
    setDraft(value);
  }
  const hand = (next: string) => {
    setKnown(next);
    onValueChange(next);
  };
  return {
    value: draft,
    onChange: (event: ChangeEvent<E>) => {
      setDraft(event.target.value);
      if (!lazy) hand(event.target.value);
    },
    onBlur: () => {
      const trimmed = draft.trim();
      setDraft(trimmed);
      if (trimmed !== value) hand(trimmed);
    },
    // Enter never reaches the editor (the node view stops it); here it just
    // doesn't add a line break, since blocks store one line per field.
    onKeyDown: (event: KeyboardEvent<E>) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      if (lazy) event.currentTarget.blur();
    },
  };
}

type Native<T> = Omit<T, "value" | "onChange" | "onBlur" | "onKeyDown" | "defaultValue">;

export function DraftInput({ value, onValueChange, lazy, className, ...props }: DraftOptions & Native<ComponentProps<"input">>) {
  const draft = useDraft<HTMLInputElement>({ value, onValueChange, lazy });
  return <Input {...props} {...draft} className={cn("h-8 bg-background", className)} />;
}

/** Grows with its text. */
export function DraftTextarea({ value, onValueChange, className, ...props }: DraftOptions & Native<ComponentProps<"textarea">>) {
  const draft = useDraft<HTMLTextAreaElement>({ value, onValueChange });
  return <Textarea {...props} {...draft} rows={1} className={cn("min-h-8 resize-none bg-background py-1.5", className)} />;
}
