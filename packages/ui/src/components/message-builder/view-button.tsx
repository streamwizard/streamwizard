"use client";

import { cn } from "../../lib/utils";

/** Edit or Preview: one of the two is picked. */
export const ViewButton = ({ picked, ...props }: React.ComponentProps<"button"> & { picked: boolean }) => (
  <button
    type="button"
    aria-pressed={picked}
    className={cn(
      "flex h-10 items-center gap-1.5 rounded-md px-3 text-sm font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 md:h-7 [&_svg]:size-4",
      picked && "bg-background text-foreground shadow-sm dark:bg-input/60",
    )}
    {...props}
  />
);
