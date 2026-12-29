"use client";

import type { ComponentType } from "react";
import { ToggleGroup, ToggleGroupItem } from "@repo/ui";
import type { OverlayItemConfig } from "@repo/ui/components/overlay/types/item";
import { presetGeometry } from "@/components/overlays/inspector-fields/preset-geometry";
import type { OverlayInspectorAppendProps } from "@/components/overlays/registry/overlay-widget-registry.types";

interface DesignPickerProps<T extends string> extends Pick<OverlayInspectorAppendProps, "item" | "updateItem"> {
  value: T;
  /** The widget's settings with that design. */
  design: (preset: T) => OverlayItemConfig;
  presets: readonly T[];
  labels: Record<T, string>;
  /** The box each design is drawn for. */
  sizes: Record<T, { w: number; h: number }>;
  /** A tiny drawing of a design, so the grid reads before the labels do. */
  Sketch: ComponentType<{ preset: T }>;
}

/** Picks a widget's design by picture, and gives the widget the box of that design. */
export function DesignPicker<T extends string>({
  item,
  updateItem,
  value,
  design,
  presets,
  labels,
  sizes,
  Sketch,
}: DesignPickerProps<T>) {
  function pick(picked: string) {
    const preset = presets.find((one) => one === picked);
    if (!preset || preset === value) return;
    // One update, so undo takes the look and the resize back together.
    updateItem(item.id, { config: design(preset), ...presetGeometry(item, sizes[preset]) });
  }

  return (
    <ToggleGroup type="single" value={value} onValueChange={pick} spacing={2} aria-label="Design" className="grid w-full grid-cols-3">
      {presets.map((preset) => (
        <ToggleGroupItem
          key={preset}
          value={preset}
          className="h-auto w-full flex-col items-stretch gap-1.5 border border-input p-1.5 text-xs font-normal data-[state=on]:border-primary data-[state=on]:bg-primary/10 data-[state=on]:text-foreground"
        >
          <div className="flex h-9 items-center justify-center">
            <Sketch preset={preset} />
          </div>
          <span className="text-center">{labels[preset]}</span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
