"use client";

import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, Trash2 } from "lucide-react";
import type { MessageIssue } from "@repo/discord-message";
import { cn } from "../../lib/utils";
import { ToolbarButton } from "./toolbar-button";

/** For what is there to edit with, and not in Discord. The builder's preview goes without. */
export const EDIT_ONLY = "group-data-preview/builder:hidden";

/** An empty part of an element: a box that shows where it goes. An outline, so that typing in it moves nothing. */
export const EMPTY_PART = "outline outline-1 outline-dashed outline-offset-2 outline-white/20 hover:outline-white/40";

/** Controls stay out of the way until the element is hovered or focused; touch screens have no hover, so they always show. */
export const REVEAL = cn(
  "opacity-0 transition-opacity group-hover/element:opacity-100 group-focus-within/element:opacity-100 pointer-coarse:opacity-100",
  EDIT_ONLY,
);

/**
 * The tools of an element, over its top right corner. A touch screen shows them
 * all the time and a narrow one has no room there, so there they get a line of
 * their own instead of covering what is above.
 */
export const TOOLS = cn(
  "flex flex-wrap items-center justify-end gap-1",
  "sm:pointer-fine:absolute sm:pointer-fine:-top-4 sm:pointer-fine:right-2 sm:pointer-fine:z-[1] sm:pointer-fine:flex-nowrap",
  "sm:pointer-fine:opacity-0 sm:pointer-fine:transition-opacity",
  "sm:pointer-fine:group-hover/element:opacity-100 sm:pointer-fine:group-focus-within/element:opacity-100",
  EDIT_ONLY,
);

/** The small controls on one part of an element: a field, a part of a fold-out. */
export const PART_BUTTON = "rounded p-0.5 text-[#949ba4] hover:text-white";

interface ElementShellProps {
  id: string;
  /** "Welcome banner", "Rules embed": names the element for screen readers. */
  name: string;
  issues: MessageIssue[];
  sortable: boolean;
  disabled?: boolean;
  onDelete: () => void;
  /** The panel next to the message is about this one. */
  marked: boolean;
  /** Somebody clicked in it, or went there with the keyboard. */
  onSelect: () => void;
  /** Its own width and corners. */
  className: string;
  /** The + on its top edge, for the first element, and the one on its bottom edge. */
  before?: React.ReactNode;
  after?: React.ReactNode;
  children: React.ReactNode;
}

/** What every element gets: drag handle on the left, delete on the right, a + on its edge, its problems underneath. */
export function ElementShell({ id, name, issues, sortable, disabled, onDelete, marked, onSelect, className, before, after, children }: ElementShellProps) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled: !sortable || disabled,
  });

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("group/element relative", isDragging && "z-10 opacity-80")}
    >
      {before}
      {sortable && (
        <ToolbarButton
          ref={setActivatorNodeRef}
          label={`Reorder ${name}`}
          disabled={disabled}
          className={cn("absolute -left-9 top-1 cursor-grab touch-none active:cursor-grabbing", REVEAL)}
          {...attributes}
          {...listeners}
        >
          <GripVertical />
        </ToolbarButton>
      )}
      {sortable && (
        <ToolbarButton
          label={`Delete ${name}`}
          tone="danger"
          disabled={disabled}
          onClick={onDelete}
          className={cn("absolute -right-9 top-1", REVEAL)}
        >
          <Trash2 />
        </ToolbarButton>
      )}
      <div
        onPointerDownCapture={onSelect}
        onFocusCapture={onSelect}
        className={cn(
          className,
          "group-data-preview/builder:outline-none",
          // Where the column with the settings is, see SideColumn.
          marked && "@4xl/builder:outline-2 @4xl/builder:outline-offset-4 @4xl/builder:outline-white/70",
          issues.length > 0 && "outline outline-2 outline-offset-2 outline-[#f23f43] @4xl/builder:outline-[#f23f43]",
        )}
      >
        {children}
      </div>
      {issues.length > 0 && (
        <ul className={cn("mt-1.5 space-y-0.5 text-xs text-[#ffb3b5]", EDIT_ONLY)} aria-live="polite">
          {issues.map((issue, i) => (
            <li key={i}>{issue.message}</li>
          ))}
        </ul>
      )}
      {after}
    </div>
  );
}
