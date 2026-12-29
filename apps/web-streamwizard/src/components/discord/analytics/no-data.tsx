import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface NoDataProps {
  /** Why there is nothing, or when there will be. */
  children: ReactNode;
  /** The shape of the graph that comes here. */
  shape: ReactNode;
  className?: string;
}

/** A graph without numbers: its shape in gray, so everybody sees what comes here. */
export const NoData = ({ children, shape, className }: NoDataProps) => (
  <div className={cn("relative flex grow flex-col justify-center", className)}>
    <div aria-hidden className="pointer-events-none opacity-50">
      {shape}
    </div>
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 px-4 text-center text-sm text-balance">
      <p className="font-medium" data-record="true">
        No data yet
      </p>
      <p className="text-muted-foreground max-w-sm">{children}</p>
    </div>
  </div>
);

/** Lines of a graph with something on it that says nothing. `from` and `to`: what is under it. */
const Frame = ({ from, to, low = false, children }: { from: string; to: string; low?: boolean; children: ReactNode }) => (
  <div className={cn("flex h-56 flex-col gap-2", low && "h-40")}>
    <div className="relative min-h-0 grow">
      <div className="absolute inset-0 flex flex-col justify-between">
        {[0, 1, 2, 3].map((line) => (
          <div key={line} className="border-t" />
        ))}
      </div>
      {children}
    </div>
    <p className="text-muted-foreground flex justify-between text-xs">
      <span>{from}</span>
      <span>{to}</span>
    </p>
  </div>
);

const WAVE = "M0,30 C8,28 10,20 16,20 S24,29 32,28 S42,12 50,13 S60,26 68,25 S78,8 86,10 S96,20 100,19";

export const AreaShape = ({ from, to }: { from: string; to: string }) => (
  <Frame from={from} to={to}>
    <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="absolute inset-0 size-full">
      <path d={`${WAVE} L100,40 L0,40 Z`} className="fill-muted/60" />
      <path d={WAVE} fill="none" strokeWidth={2} vectorEffect="non-scaling-stroke" className="stroke-muted-foreground/40" />
    </svg>
  </Frame>
);

const HEIGHTS = [20, 35, 25, 50, 40, 65, 45, 80, 60, 90, 70, 55, 75, 45, 60, 30];

/** Up for who joined, down for who left. */
export const UpAndDownShape = ({ from, to }: { from: string; to: string }) => (
  <Frame from={from} to={to} low>
    <div className="absolute inset-0 flex justify-around">
      {HEIGHTS.map((height, index) => (
        <div key={index} className="flex h-full w-[4%] max-w-5 flex-col">
          <div className="flex h-3/5 items-end">
            <div className="bg-muted w-full rounded-t" style={{ height: `${height}%` }} />
          </div>
          <div className="h-2/5 pt-px">
            <div className="bg-muted/60 w-full rounded-b" style={{ height: `${100 - height}%` }} />
          </div>
        </div>
      ))}
    </div>
  </Frame>
);

export const RowsShape = ({ rows = [90, 65, 45, 30, 20] }: { rows?: number[] }) => (
  <div className="space-y-1.5">
    {rows.map((width) => (
      <div key={width} className="bg-muted h-9 rounded-md" style={{ width: `${width}%` }} />
    ))}
  </div>
);
