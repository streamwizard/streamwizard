import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

// The bevel every blocky element shares: light on the top-left edge, shade on
// the bottom-right, like a block face lit from above. Inset, so it adds no
// size and no drop shadow.

export const BLOCK_BEVEL = "shadow-[inset_3px_3px_0_rgb(255_255_255/0.12),inset_-3px_-3px_0_rgb(0_0_0/0.35)]";

/** The download button: wizard purple, bevelled, pressed in on click. */
export const BLOCK_BUTTON =
  "inline-flex items-center justify-center gap-2 rounded-xs bg-[var(--color-three)] font-semibold text-neutral-950 " +
  "shadow-[inset_3px_3px_0_rgb(255_255_255/0.35),inset_-3px_-4px_0_rgb(0_0_0/0.28)] " +
  "transition-[filter,translate] duration-150 hover:brightness-110 active:translate-y-px " +
  "active:shadow-[inset_3px_3px_0_rgb(0_0_0/0.18),inset_-2px_-2px_0_rgb(255_255_255/0.2)] " +
  "focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring dark:focus-visible:outline-[var(--color-three)] motion-reduce:transition-none";

/** A square, bevelled block holding a number or an icon. */
export function BlockTile({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "grid size-10 shrink-0 place-items-center rounded-xs bg-foreground/[0.06] text-sm font-semibold text-foreground tabular-nums",
        BLOCK_BEVEL,
        className,
      )}
    >
      {children}
    </span>
  );
}
