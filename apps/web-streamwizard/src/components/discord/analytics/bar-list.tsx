import type { ReactNode } from "react";

interface BarLineProps {
  /** Truncated when it is too long. */
  name: ReactNode;
  value: string;
  /** How long the bar is, from 0 to 1. */
  part: number;
  /** What it stands for. The same as everything else when it is left out. */
  color?: string;
  /** Next to the value, like what changed. */
  children?: ReactNode;
}

/** One line of a list: what it is and how much, on a bar that shows how much that is next to the others. */
export function BarLine({ name, value, part, color = "var(--chart-1)", children }: BarLineProps) {
  return (
    <li className="relative flex min-h-9 items-center justify-between gap-3 px-3 text-sm">
      <div aria-hidden className="absolute inset-y-0 left-0 rounded-md" style={{ width: `${part * 100}%`, background: `color-mix(in oklab, ${color} 30%, transparent)` }} />
      <span className="relative min-w-0 truncate">{name}</span>
      <span className="relative flex shrink-0 items-center gap-2">
        {children}
        <span className="font-medium tabular-nums">{value}</span>
      </span>
    </li>
  );
}

/** As many lines as a short list still has room for. */
const PLACES = 5;

/** The places in a list nobody took yet, so a short one doesn't leave a hole. */
export const FreePlaces = ({ taken }: { taken: number }) =>
  Array.from({ length: Math.max(0, PLACES - taken) }, (_, index) => <li key={index} aria-hidden className="bg-muted/40 h-9 rounded-md" />);
