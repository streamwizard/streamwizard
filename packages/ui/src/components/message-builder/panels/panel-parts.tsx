"use client";

import { ChevronDown, Copy } from "lucide-react";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../../ui/collapsible";
import { Slider } from "../../ui/slider";
import { ColorDot } from "../color-dot";

// What the panels next to the message are made of.

export const Choice = ({ picked, className, ...props }: React.ComponentProps<"button"> & { picked: boolean }) => (
  <button
    type="button"
    aria-pressed={picked}
    className={cn(
      "flex h-11 items-center justify-center gap-1.5 rounded-md border px-2 text-sm transition-colors hover:bg-accent md:h-9",
      "focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
      picked && "border-primary bg-accent",
      className,
    )}
    {...props}
  />
);

interface PanelProps {
  title: string;
  /** Which of its kind this is, when the message has more: "1 of 2". */
  place?: string;
  /** At the end of the line with the title. */
  aside?: React.ReactNode;
  disabled?: boolean;
  className?: string;
  children: React.ReactNode;
}

/** The settings of one part of the message. */
export const Panel = ({ title, place, aside, disabled, className, children }: PanelProps) => (
  <section aria-label={place ? `${title} ${place}` : title} inert={disabled} className={cn("space-y-3 text-foreground", className)}>
    <div className="flex min-h-8 items-center justify-between gap-2">
      <h3 className="text-sm font-medium">
        {title} {place && <span className="font-normal text-muted-foreground">{place}</span>}
      </h3>
      {aside}
    </div>
    {children}
  </section>
);

interface GroupProps {
  label: string;
  /** At the end of the line with the label, like the color of what is picked. */
  aside?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}

export const Group = ({ label, aside, children, className }: GroupProps) => (
  <div role="group" aria-label={label} className="space-y-1.5">
    <div className={cn("flex items-center justify-between gap-2", aside && "min-h-7")}>
      <p className="text-sm text-muted-foreground">{label}</p>
      {aside}
    </div>
    <div className={cn("flex flex-wrap gap-1.5", className)}>{children}</div>
  </div>
);

type ColorOfProps = Pick<React.ComponentProps<typeof ColorDot>, "color" | "onChange" | "reset"> & { what: string };

/** The color of the group it is in. */
export const ColorOf = ({ what, ...dot }: ColorOfProps) => (
  <span className="flex items-center gap-2 text-sm text-muted-foreground">
    <span aria-hidden>Color</span>
    <ColorDot label={what} {...dot} />
  </span>
);

/** What most people never need. */
export const MoreOptions = ({ children }: { children: React.ReactNode }) => (
  <Collapsible className="border-t pt-2">
    <CollapsibleTrigger className="group flex h-11 w-full items-center justify-between rounded-md text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 md:h-8">
      More options
      <ChevronDown aria-hidden className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
    </CollapsibleTrigger>
    <CollapsibleContent className="space-y-4 pt-2">{children}</CollapsibleContent>
  </Collapsible>
);

export const Note = ({ children }: { children: React.ReactNode }) => <p className="text-sm text-muted-foreground">{children}</p>;

interface PercentProps {
  label: string;
  aside?: React.ReactNode;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}

export const Percent = ({ label, aside, value, min, max, onChange }: PercentProps) => (
  <div className="space-y-2">
    <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
      <span className="mr-auto">{label}</span>
      <span className="tabular-nums">{value}%</span>
      {aside}
    </div>
    <Slider aria-label={label} value={[value]} min={min} max={max} step={5} onValueChange={([next]) => next !== undefined && onChange(next)} />
  </div>
);

export const PanelFooter = ({ children }: { children: React.ReactNode }) => <div className="flex flex-wrap gap-1 border-t pt-2 empty:hidden">{children}</div>;

/** Gives the other banners the same look. Nothing when they have it already. */
export const CopyToAll = ({ onCopy }: { onCopy: (() => void) | undefined }) =>
  onCopy && (
    <Button variant="ghost" size="sm" onClick={onCopy}>
      <Copy /> Use on every banner
    </Button>
  );
