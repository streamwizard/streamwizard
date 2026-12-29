"use client";

import type { WidgetTextConfig } from "@repo/ui/overlay";
import { FontWeightSelect } from "@/components/overlays/inspector-fields/font-weight-select";
import { GoogleFontSelect } from "@/components/overlays/inspector-fields/google-font-select";
import { SliderField } from "@/components/overlays/inspector-fields/slider-field";
import { SwitchField } from "@/components/overlays/inspector-fields/switch-field";

type TextLook = Omit<WidgetTextConfig, "textColor">;

interface TextLookFieldsProps {
  /** Starts every field's element id. */
  idPrefix: string;
  cfg: TextLook;
  size: { min: number; max: number };
  onChange: (updates: Partial<TextLook>) => void;
}

/** Font, weight, size and shadow. */
export function TextLookFields({ idPrefix, cfg, size, onChange }: TextLookFieldsProps) {
  return (
    <div className="space-y-4">
      <GoogleFontSelect id={`${idPrefix}-font-family`} value={cfg.fontFamily} onValueChange={(fontFamily) => onChange({ fontFamily })} />
      <FontWeightSelect
        id={`${idPrefix}-font-weight`}
        triggerClassName="w-full"
        value={cfg.fontWeight}
        onValueChange={(fontWeight) => onChange({ fontWeight })}
      />
      <SliderField
        id={`${idPrefix}-font-size`}
        label="Font size"
        unit="px"
        value={cfg.fontSize}
        min={size.min}
        max={size.max}
        onChange={(fontSize) => onChange({ fontSize })}
      />
      <SwitchField
        id={`${idPrefix}-text-shadow`}
        label="Text shadow"
        hint="Keeps the text readable over bright game footage."
        checked={cfg.textShadow}
        onCheckedChange={(textShadow) => onChange({ textShadow })}
      />
    </div>
  );
}
