"use client";

import { useMemo } from "react";
import { ColorPicker, Label } from "@repo/ui";
import { GoogleFontSelect } from "@/components/overlays/inspector-fields/google-font-select";
import { InspectorHint } from "@/components/overlays/editor/inspector/inspector-hint";
import { InspectorSection } from "@/components/shared/inspector-section";
import { SegmentedField, type SegmentedOption } from "@/components/overlays/inspector-fields/segmented-field";
import { SliderField } from "@/components/overlays/inspector-fields/slider-field";
import { SwitchField } from "@/components/overlays/inspector-fields/switch-field";
import {
  WORKFLOW_PLAYER_LIMITS,
  normalizeWorkflowPlayerWidgetConfig,
  type WorkflowPlayerCaptionPosition,
  type WorkflowPlayerWidgetItemConfig,
} from "@repo/ui/overlay";
import type { OverlayInspectorAppendProps } from "../../registry/overlay-widget-registry.types";

const CAPTION_OPTIONS: readonly SegmentedOption<WorkflowPlayerCaptionPosition>[] = [
  { value: "top", label: "Above" },
  { value: "bottom", label: "Below" },
];

export function WorkflowPlayerWidgetSettings({ item, updateItem }: OverlayInspectorAppendProps) {
  const cfg = useMemo(() => normalizeWorkflowPlayerWidgetConfig(item.config), [item.config]);

  function patchConfig(updates: Partial<WorkflowPlayerWidgetItemConfig>) {
    updateItem(item.id, { config: { ...cfg, ...updates } });
  }

  return (
    <div className="space-y-6">
      <InspectorSection title="Playback" defaultOpen>
        <div className="space-y-4">
          <div className="flex items-start gap-1 text-xs text-muted-foreground">
            <span>Your workflows pick this player in their "Show a clip" and "Show a message" steps.</span>
            <InspectorHint label="About the Workflow player">
              It stays empty until a workflow sends it something. Clips and messages play one at a time, in the order they
              arrive.
            </InspectorHint>
          </div>
          <SwitchField
            id="workflow-player-mute"
            label="Mute clips"
            hint="Play clips without their sound."
            checked={cfg.muteClips}
            onCheckedChange={(muteClips) => patchConfig({ muteClips })}
          />
        </div>
      </InspectorSection>

      <InspectorSection title="Caption" defaultOpen>
        <div className="space-y-4">
          <SegmentedField
            id="workflow-player-caption-position"
            label="Position"
            value={cfg.captionPosition}
            options={CAPTION_OPTIONS}
            onChange={(captionPosition) => patchConfig({ captionPosition })}
          />
          <GoogleFontSelect
            id="workflow-player-font-family"
            value={cfg.fontFamily}
            onValueChange={(fontFamily) => patchConfig({ fontFamily })}
          />
          <SliderField
            id="workflow-player-font-size"
            label="Font size"
            unit="px"
            value={cfg.fontSize}
            min={WORKFLOW_PLAYER_LIMITS.fontSize.min}
            max={WORKFLOW_PLAYER_LIMITS.fontSize.max}
            onChange={(fontSize) => patchConfig({ fontSize })}
          />
          <div className="space-y-1.5">
            <Label className="text-xs">Color</Label>
            <ColorPicker value={cfg.color} onChange={(color) => patchConfig({ color })} aria-label="Caption color" />
          </div>
          <SwitchField
            id="workflow-player-shadow"
            label="Text shadow"
            checked={cfg.textShadow}
            onCheckedChange={(textShadow) => patchConfig({ textShadow })}
          />
        </div>
      </InspectorSection>
    </div>
  );
}
