"use client";

import { Monitor, MoveHorizontal, Smartphone } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@repo/ui";
import type { PreviewSize } from "@/lib/cms/editor/preview-size";

const SIZES = [
  { size: "fit", name: "As wide as the pane", icon: MoveHorizontal },
  { size: "phone", name: "Phone, 390 pixels wide", icon: Smartphone },
  { size: "desktop", name: "Desktop, 1280 pixels wide", icon: Monitor },
] as const;

interface SizeSwitchProps {
  size: PreviewSize;
  onChange: (size: PreviewSize) => void;
}

export function SizeSwitch({ size, onChange }: SizeSwitchProps) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      value={size}
      // Pressing the one that's on would turn them all off.
      onValueChange={(next) => next && onChange(next as PreviewSize)}
      aria-label="Screen size"
    >
      {SIZES.map(({ size: value, name, icon: Icon }) => (
        <ToggleGroupItem
          key={value}
          value={value}
          aria-label={name}
          title={name}
          className="h-11 min-w-11 md:h-8 md:min-w-8"
        >
          <Icon aria-hidden />
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
