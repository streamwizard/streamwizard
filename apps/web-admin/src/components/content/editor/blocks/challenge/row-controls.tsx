"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { EditButton } from "@/components/content/editor/lockable";

// The move and delete buttons on a row of a quick start, commands or settings
// block, and the add button under a list. Rows are found by data-row (their
// index in the block's list) inside the nearest data-row-list, so focus can
// follow a row after it moves or appears.

/** Focuses the first of `selectors` found in row `index`, once the block has drawn its new attrs. */
export function focusRow(from: Element | null, index: number, selectors: string[], select = false) {
  const list = from?.closest("[data-row-list]");
  // updateAttributes reaches the view a microtask later; a frame is after that.
  requestAnimationFrame(() => {
    const target = selectors
      .map((selector) => list?.querySelector<HTMLElement>(`[data-row="${index}"] ${selector}`))
      .find(Boolean);
    target?.focus();
    if (select && target instanceof HTMLInputElement) target.select();
  });
}

export function RowControls({
  name,
  canMoveUp,
  canMoveDown,
  onMove,
  onRemove,
}: {
  /** What the row is, for screen readers: "command /challenge start", "step 2". */
  name: string;
  canMoveUp: boolean;
  canMoveDown: boolean;
  /** Moves the row and returns its new index. */
  onMove: (delta: -1 | 1) => number;
  onRemove: () => void;
}) {
  const move = (button: HTMLElement, delta: -1 | 1) => {
    const index = onMove(delta);
    focusRow(button, index, [`[data-move="${delta}"]:not(:disabled)`, "[data-move]:not(:disabled)"]);
  };
  return (
    <div className="flex shrink-0 items-start gap-0.5">
      <EditButton
        type="button"
        variant="ghost"
        size="icon-sm"
        data-move="-1"
        disabled={!canMoveUp}
        aria-label={`Move ${name} up`}
        onClick={(event) => move(event.currentTarget, -1)}
      >
        <ArrowUp aria-hidden />
      </EditButton>
      <EditButton
        type="button"
        variant="ghost"
        size="icon-sm"
        data-move="1"
        disabled={!canMoveDown}
        aria-label={`Move ${name} down`}
        onClick={(event) => move(event.currentTarget, 1)}
      >
        <ArrowDown aria-hidden />
      </EditButton>
      <EditButton
        type="button"
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground hover:text-destructive"
        aria-label={`Delete ${name}`}
        onClick={onRemove}
      >
        <Trash2 aria-hidden />
      </EditButton>
    </div>
  );
}

export function AddRowButton({
  label,
  disabled,
  disabledHint,
  onAdd,
}: {
  label: string;
  disabled?: boolean;
  /** Why it's disabled (the list is full). */
  disabledHint?: string;
  onAdd: (button: HTMLElement) => void;
}) {
  return (
    <EditButton
      type="button"
      size="sm"
      variant="outline"
      disabled={disabled}
      title={disabled ? disabledHint : undefined}
      onClick={(event) => onAdd(event.currentTarget)}
    >
      <Plus aria-hidden />
      {label}
    </EditButton>
  );
}

/** A small warning under a row: what sanitizing on save will drop. */
export function RowWarning({ id, text }: { id: string; text: string | null }) {
  if (!text) return null;
  return (
    <p id={id} className="text-xs text-amber-600 dark:text-amber-400">
      {text}
    </p>
  );
}
