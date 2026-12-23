"use client";

import type { ChangeEvent, ComponentProps, KeyboardEvent } from "react";
import { Input, Textarea } from "@/components/content/editor/lockable";
import { useHandedText } from "@/hooks/use-handed-text";
import { cn } from "@/lib/utils";

// Text fields inside a block's node view. Each keeps what's typed and hands it
// over on every change (useHandedText says why it doesn't show the block's value).

interface DraftOptions {
  value: string;
  onValueChange: (value: string) => void;
  /** Hand the value over on blur or Enter only, not per keystroke (a category rename). */
  lazy?: boolean;
}

function useDraft<E extends HTMLInputElement | HTMLTextAreaElement>({ value, onValueChange, lazy }: DraftOptions) {
  const { text, setText, hand } = useHandedText(value, onValueChange);
  return {
    value: text,
    onChange: (event: ChangeEvent<E>) => {
      setText(event.target.value);
      if (!lazy) hand(event.target.value);
    },
    onBlur: () => {
      const trimmed = text.trim();
      setText(trimmed);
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
