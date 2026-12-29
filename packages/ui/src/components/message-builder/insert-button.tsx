"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { cn } from "../../lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { REVEAL } from "./element-shell";

interface InsertButtonProps {
  /** "Add below Welcome banner": where it goes. */
  label: string;
  side: "top" | "bottom";
  /** The menu. `close` is for when something was picked. */
  children: (close: () => void) => React.ReactNode;
}

/**
 * The + on the edge between two parts of the message. A mouse sees it while
 * it is near; a touch screen always does, on a line of its own.
 */
export function InsertButton({ label, side, children }: InsertButtonProps) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className={cn(
        "flex justify-center pointer-fine:absolute pointer-fine:inset-x-0 pointer-fine:z-[2] pointer-fine:pointer-events-none",
        side === "bottom" ? "pointer-coarse:pt-2 pointer-fine:-bottom-4" : "pointer-coarse:pb-2 pointer-fine:-top-4",
        REVEAL,
        open && "opacity-100",
      )}
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={label}
            title={label}
            className="pointer-events-auto flex size-9 items-center justify-center rounded-full bg-[#5865f2] text-white shadow-md outline-none transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-white pointer-fine:size-6"
          >
            <Plus className="size-4" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="center"
          collisionPadding={12}
          aria-label={label}
          className="max-h-[min(30rem,var(--radix-popover-content-available-height))] w-[min(36rem,calc(100vw-1.5rem))] overflow-y-auto p-3"
        >
          {children(() => setOpen(false))}
        </PopoverContent>
      </Popover>
    </div>
  );
}
