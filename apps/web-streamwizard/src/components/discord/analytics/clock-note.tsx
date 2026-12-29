import type { ReactNode } from "react";

/** Whose time it is, for anything with an hour in it. What is inside comes before it. */
export const ClockNote = ({ timeZone, children }: { timeZone: string; children?: ReactNode }) => (
  <p className="text-muted-foreground text-xs">
    {children} Times are on the clock of {timeZone.replaceAll("_", " ")}.
  </p>
);
