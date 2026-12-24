"use client";

import { Badge } from "@repo/ui";
import { useUpToDate } from "@/hooks/use-up-to-date";

/** In the header of every page: shows while something on the page couldn't be refreshed. */
export function NotUpToDate() {
  const upToDate = useUpToDate();
  return (
    // Always there, so a screen reader hears it appear. Out of the row while empty, so it takes no space.
    <span role="status" className="empty:absolute">
      {!upToDate && (
        <Badge variant="outline" className="border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400">
          Not up to date
        </Badge>
      )}
    </span>
  );
}
