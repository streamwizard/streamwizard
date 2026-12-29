"use client";

import { useRef, useState } from "react";
import { Plus } from "lucide-react";
import { DISCORD_LIMITS, ROW_SIZES, addFieldRow, fieldCount, type EmbedField, type RowSize } from "@repo/discord-message";
import { cn } from "../../lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { newRow } from "./embed-parts";
import { KEEP_TYPING } from "./inline-text";
import { Choice, Note } from "./panels/panel-parts";
import { ToolbarButton } from "./toolbar-button";

// How many texts stand next to each other in a row. Picked by picture.

const NAMES: Record<RowSize, { label: string; short: string }> = {
  1: { label: "One text", short: "1 text" },
  2: { label: "Two texts next to each other", short: "2 texts" },
  3: { label: "Three texts next to each other", short: "3 texts" },
};

/** What the row looks like: a small box for every text. */
const Drawing = ({ size, className }: { size: RowSize; className?: string }) => (
  <span aria-hidden className={cn("flex h-4 w-12 gap-0.5", className)}>
    {Array.from({ length: size }, (_, i) => (
      <span key={i} className="flex-1 rounded-[3px] bg-current opacity-60" />
    ))}
  </span>
);

interface SizesProps {
  /** Which one it is now. */
  size?: RowSize;
  /** Which ones there is room for. */
  sizes: readonly RowSize[];
  onSize: (size: RowSize) => void;
}

/** The row sizes as pictures with words, for a panel or a menu. */
export function RowSizes({ size, sizes, onSize }: SizesProps) {
  if (sizes.length === 0) return <Note>This is all the text Discord takes. Remove a row to add another.</Note>;
  return (
    <div className="grid w-full grid-cols-3 gap-1.5">
      {sizes.map((each) => (
        <Choice key={each} picked={each === size} aria-label={NAMES[each].label} className="h-auto flex-col gap-2 py-3 md:h-auto" onClick={() => onSize(each)}>
          <Drawing size={each} />
          {NAMES[each].short}
        </Choice>
      ))}
    </div>
  );
}

/** The same in small, for the tools on a text, where there is no panel. */
export const RowSizeButtons = ({ size, sizes, onSize, className }: SizesProps & { className?: string }) => (
  <div role="group" aria-label="Texts next to each other" className={cn("flex gap-1", className)}>
    {sizes.map((each) => (
      <ToolbarButton
        key={each}
        label={NAMES[each].label}
        aria-pressed={each === size}
        onClick={() => onSize(each)}
        className={cn("h-11 w-12 sm:pointer-fine:h-7 sm:pointer-fine:w-9", each === size && "border-white/60 text-white")}
      >
        <Drawing size={each} className="h-3.5 w-7" />
      </ToolbarButton>
    ))}
  </div>
);

/** The sizes of a row that can still be added. */
export const sizesToAdd = (fields: readonly EmbedField[]) => ROW_SIZES.filter((size) => fieldCount(addFieldRow(fields, newRow(size))) <= DISCORD_LIMITS.embedFields);

interface AddRowMenuProps {
  fields: readonly EmbedField[];
  disabled?: boolean;
  onAdd: (size: RowSize) => void;
  className?: string;
}

/** The button under the text of a block, and its three pictures. */
export function AddRowMenu({ fields, disabled, onAdd, className }: AddRowMenuProps) {
  const [open, setOpen] = useState(false);
  const added = useRef(false);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        added.current = false;
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          onMouseDown={KEEP_TYPING}
          className={cn(
            "flex h-11 items-center gap-1.5 rounded-[4px] border border-dashed border-white/25 px-2.5 text-sm text-[#b5bac1] sm:pointer-fine:h-8",
            "enabled:hover:border-white/50 enabled:hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865f2]",
            className,
          )}
        >
          <Plus aria-hidden className="size-4" /> Add a row of text
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Add a row of text"
        className="w-80 max-w-[calc(100vw-2rem)] space-y-2 p-3"
        // On the menu itself: a line around the first one looks like it is picked.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          if (e.currentTarget instanceof HTMLElement) e.currentTarget.focus();
        }}
        // A new row takes the cursor. Without one it goes back to the button.
        onCloseAutoFocus={(e) => added.current && e.preventDefault()}
      >
        <p className="text-sm font-medium">How many texts next to each other?</p>
        <RowSizes
          sizes={open ? sizesToAdd(fields) : []}
          onSize={(size) => {
            added.current = true;
            setOpen(false);
            onAdd(size);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
