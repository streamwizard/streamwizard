"use client";

import { useDraggable, useDroppable } from "@dnd-kit/core";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, Link2, Trash2 } from "lucide-react";
import type { EmbedField, FieldDropSide, RowSize } from "@repo/discord-message";
import { cn } from "../../lib/utils";
import { RowSizeButtons } from "./row-size";
import { ToolbarButton } from "./toolbar-button";

// The line that shows where the field lands. It reaches into the gap, so the lines of a row join up.
const MARKER: Record<FieldDropSide, string> = {
  left: "-left-2.5 top-0 bottom-0 w-1",
  right: "-right-2.5 top-0 bottom-0 w-1",
  above: "-top-1.5 -left-2 -right-2 h-1",
  below: "-bottom-1.5 -left-2 -right-2 h-1",
};

/** A button with a word on it, large enough for a finger on a touch screen. */
const FieldTool = ({ children, className, ...props }: React.ComponentProps<typeof ToolbarButton>) => (
  <ToolbarButton className={cn("h-11 w-auto gap-1.5 px-3 text-sm sm:pointer-fine:h-7 sm:pointer-fine:px-2", className)} {...props}>
    {children}
  </ToolbarButton>
);

interface FieldShellProps {
  field: EmbedField;
  span: string;
  /** One text has nowhere to go. */
  draggable: boolean;
  disabled?: boolean;
  /** Somebody clicked it, so it shows its tools. */
  picked: boolean;
  onPick: () => void;
  marker: FieldDropSide | null;
  /** The first one of its row. */
  first: boolean;
  /** How many texts its row has, and could have. */
  size: RowSize;
  sizes: readonly RowSize[];
  onSize: (size: RowSize) => void;
  onRemove: () => void;
  linkMenu: (button: React.ReactNode) => React.ReactNode;
  children: React.ReactNode;
}

/** One text of a row, with a grip in front of it, and its tools once it is clicked. */
export function FieldShell({ field, span, draggable, disabled, picked, onPick, marker, first, size, sizes, onSize, onRemove, linkMenu, children }: FieldShellProps) {
  const off = !draggable || disabled;
  const { attributes, listeners, setNodeRef: setDragRef, setActivatorNodeRef, transform, isDragging } = useDraggable({ id: field.id, disabled: off });
  const { setNodeRef: setDropRef } = useDroppable({ id: field.id, disabled: off });

  return (
    <div
      ref={(node) => {
        setDragRef(node);
        setDropRef(node);
      }}
      onClickCapture={onPick}
      onFocusCapture={onPick}
      style={{ transform: CSS.Translate.toString(transform) }}
      className={cn(
        "group/field relative min-w-0 rounded-sm",
        span,
        // A row that leaves room at its end keeps the next one out of it.
        first && "sm:col-start-1",
        picked && !disabled && "outline-1 outline-offset-4 outline-white/40",
        isDragging && "pointer-events-none z-10 bg-[#2b2d31] opacity-80 ring-1 ring-[#5865f2]",
      )}
    >
      {children}
      {marker && <span aria-hidden className={cn("pointer-events-none absolute rounded-full bg-[#5865f2]", MARKER[marker])} />}
      {!disabled && (
        // Around the field next to a mouse. On a touch screen on a line under it, and only of the one that is picked.
        <div className={cn("mt-2 flex-wrap gap-1.5 sm:pointer-fine:contents", picked ? "flex" : "hidden")}>
          {draggable && (
            <button
              ref={setActivatorNodeRef}
              type="button"
              {...attributes}
              {...listeners}
              aria-label="Drag this text"
              title="Drag to move"
              className={cn(
                "flex h-11 w-11 cursor-grab touch-none items-center justify-center rounded-md border border-black/30 text-[#b5bac1] outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-[#5865f2] active:cursor-grabbing",
                "sm:pointer-fine:absolute sm:pointer-fine:-left-[15px] sm:pointer-fine:inset-y-0 sm:pointer-fine:h-auto sm:pointer-fine:w-3.5 sm:pointer-fine:border-0",
                "sm:pointer-fine:opacity-0 sm:pointer-fine:group-hover/field:opacity-100 sm:pointer-fine:focus-visible:opacity-100",
                picked && "sm:pointer-fine:opacity-100",
              )}
            >
              <GripVertical className="size-4 shrink-0" />
            </button>
          )}
          {picked && !isDragging && (
            <div
              className={cn(
                "contents sm:pointer-fine:absolute sm:pointer-fine:bottom-full sm:pointer-fine:z-[1] sm:pointer-fine:mb-1.5 sm:pointer-fine:flex sm:pointer-fine:gap-1",
                first ? "sm:pointer-fine:left-0" : "sm:pointer-fine:right-0",
                "sm:pointer-fine:opacity-0 sm:pointer-fine:group-hover/element:opacity-100 sm:pointer-fine:group-focus-within/element:opacity-100",
              )}
            >
              {/* The panel next to the message has these too, where there is one. */}
              <RowSizeButtons size={size} sizes={sizes} onSize={onSize} className="@4xl/builder:hidden" />
              {linkMenu(
                <FieldTool label="Add a link in this text">
                  <Link2 /> Link
                </FieldTool>,
              )}
              <FieldTool label="Remove this text" tone="danger" onClick={onRemove}>
                <Trash2 /> Remove
              </FieldTool>
            </div>
          )}
          {picked && size > 1 && <p className="w-full text-sm text-[#b5bac1] sm:hidden">On a computer these texts stand next to each other.</p>}
        </div>
      )}
    </div>
  );
}
