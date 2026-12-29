"use client";

import { cn } from "@repo/ui";
import {
  POLL_WIDGET_PRESET_LABELS,
  POLL_WIDGET_PRESET_SIZES,
  POLL_WIDGET_PRESETS,
  type PollWidgetItemConfig,
  type PollWidgetPreset,
} from "@repo/ui/overlay";
import type { OverlayInspectorAppendProps } from "@/components/overlays/registry/overlay-widget-registry.types";
import { DesignPicker } from "@/components/overlays/widgets/shared/design-picker";
import { InspectorSection } from "@/components/shared/inspector-section";

function PresetSketch({ preset }: { preset: PollWidgetPreset }) {
  const fills = ["bg-primary/80", "bg-primary/55", "bg-primary/35"];
  const track = "bg-muted-foreground/25";
  switch (preset) {
    case "bars":
      return (
        <div className="flex w-full flex-col gap-0.5">
          {[0.7, 0.45, 0.2].map((w, i) => (
            <div key={i} className={cn("h-1.5 w-full overflow-hidden rounded-full", track)}>
              <div className={cn("h-full rounded-full", fills[i])} style={{ width: `${w * 100}%` }} />
            </div>
          ))}
        </div>
      );
    case "columns":
      return (
        <div className="flex h-8 w-full items-end justify-center gap-1">
          {[1, 0.6, 0.3].map((h, i) => (
            <div key={i} className={cn("w-2.5 rounded-t-sm", fills[i])} style={{ height: `${h * 100}%` }} />
          ))}
        </div>
      );
    case "donut":
      return (
        <svg viewBox="0 0 24 24" className="size-8" aria-hidden>
          <circle cx="12" cy="12" r="9" fill="none" strokeWidth="4" className="stroke-muted-foreground/25" />
          <circle cx="12" cy="12" r="9" fill="none" strokeWidth="4" strokeDasharray="30 56.5" transform="rotate(-90 12 12)" className="stroke-primary/80" />
          <circle cx="12" cy="12" r="9" fill="none" strokeWidth="4" strokeDasharray="15 56.5" strokeDashoffset="-31" transform="rotate(-90 12 12)" className="stroke-primary/45" />
        </svg>
      );
    case "strip":
      return (
        <div className="flex w-full flex-col gap-1">
          <div className="flex justify-between">
            <div className="h-1 w-5 rounded-full bg-muted-foreground/50" />
            <div className="h-1 w-3 rounded-full bg-primary/70" />
          </div>
          <div className="flex h-0.5 w-full">
            <div className={cn("h-full w-1/2", fills[0])} />
            <div className={cn("h-full w-1/3", fills[1])} />
            <div className={cn("h-full flex-1", fills[2])} />
          </div>
        </div>
      );
    case "race":
      return (
        <div className="relative flex w-full flex-col gap-1.5 pr-1.5">
          {[0.75, 0.45, 0.2].map((p, i) => (
            <div key={i} className="relative h-px w-full bg-muted-foreground/40">
              <div className={cn("absolute top-1/2 size-1.5 -translate-y-1/2 rounded-full", fills[i])} style={{ left: `${p * 85}%` }} />
            </div>
          ))}
          <div
            className="absolute inset-y-0 right-0 w-1"
            style={{ backgroundImage: "repeating-conic-gradient(currentColor 0 25%, transparent 0 50%)", backgroundSize: "4px 4px" }}
          />
        </div>
      );
  }
}

type PollDesignSectionProps = Pick<OverlayInspectorAppendProps, "item" | "updateItem"> & { cfg: PollWidgetItemConfig };

/** The design picker of the poll and prediction widgets, which draw with the same designs. */
export function PollDesignSection({ item, updateItem, cfg }: PollDesignSectionProps) {
  return (
    <InspectorSection title="Design" defaultOpen>
      <DesignPicker
        item={item}
        updateItem={updateItem}
        value={cfg.preset}
        design={(preset) => ({ ...cfg, preset })}
        presets={POLL_WIDGET_PRESETS}
        labels={POLL_WIDGET_PRESET_LABELS}
        sizes={POLL_WIDGET_PRESET_SIZES}
        Sketch={PresetSketch}
      />
    </InspectorSection>
  );
}
