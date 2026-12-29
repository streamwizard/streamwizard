import type { ReactNode } from "react";

/** The same for every graph with days or hours under it. */
export const X_AXIS = { tickLine: false, axisLine: { stroke: "var(--border)" }, minTickGap: 24, tickMargin: 8 } as const;
export const Y_AXIS = { width: "auto", tickLine: false, axisLine: false, allowDecimals: false } as const;
/** Room for the number on top of the highest one. */
export const MARGIN = { top: 20, right: 8, bottom: 0, left: 0 };

export const TooltipBox = ({ children }: { children: ReactNode }) => (
  <div className="bg-popover text-popover-foreground space-y-1 rounded-lg border p-3 text-sm shadow-lg">{children}</div>
);

interface LegendProps {
  items: { label: string; color: string; shape?: "dot" | "square" }[];
}

export function Legend({ items }: LegendProps) {
  if (items.length === 0) return null;
  return (
    <ul className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-xs" data-record="true">
      {items.map(({ label, color, shape = "square" }) => (
        <li key={label} className="flex items-center gap-1.5">
          <span aria-hidden className={shape === "dot" ? "size-2 rounded-full" : "size-2.5 rounded-xs"} style={{ background: color }} />
          {label}
        </li>
      ))}
    </ul>
  );
}

interface HighestLabelProps {
  x: number;
  y: number;
  /** Where it is, from 0 to 1. At the sides the number would fall off the graph. */
  at: number;
  text: string;
}

/** The number on top of the highest one. The others are read from the side, or by pointing at them. */
export const HighestLabel = ({ x, y, at, text }: HighestLabelProps) => (
  <text aria-hidden x={x} y={y - 8} textAnchor={at > 0.9 ? "end" : at < 0.1 ? "start" : "middle"} className="fill-foreground text-xs font-medium">
    {text}
  </text>
);
