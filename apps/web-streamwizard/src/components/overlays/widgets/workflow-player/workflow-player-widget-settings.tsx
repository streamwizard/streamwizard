"use client";

import { useMemo } from "react";
import { ColorPicker, Label } from "@repo/ui";
import { FontWeightSelect } from "@/components/overlays/inspector-fields/font-weight-select";
import { GoogleFontSelect } from "@/components/overlays/inspector-fields/google-font-select";
import { InspectorHint } from "@/components/overlays/editor/inspector/inspector-hint";
import { InspectorReveal, InspectorSection } from "@/components/shared/inspector-section";
import { SegmentedField, type SegmentedOption } from "@/components/overlays/inspector-fields/segmented-field";
import { SliderField } from "@/components/overlays/inspector-fields/slider-field";
import { SwitchField } from "@/components/overlays/inspector-fields/switch-field";
import {
  ALERT_ENTER_ANIMATIONS,
  ALERT_EXIT_ANIMATIONS,
  WORKFLOW_PLAYER_LIMITS,
  normalizeWorkflowPlayerWidgetConfig,
  type WorkflowPlayerCaptionPosition,
  type WorkflowPlayerWidgetItemConfig,
} from "@repo/ui/overlay";
import type { OverlayInspectorAppendProps } from "../../registry/overlay-widget-registry.types";
import { AlertEffectField } from "../alert/alert-effect-field";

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
            <span>Your workflows pick this player in their &quot;in my overlay&quot; steps, like &quot;Play a clip in my overlay&quot;.</span>
            <InspectorHint label="About the Workflow player">
              It stays empty until a workflow sends it something. Clips, videos and messages show one at a time, in the order
              they arrive. Sounds play right away, next to what&apos;s on screen.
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

      <InspectorSection title="Animation" defaultOpen>
        <div className="space-y-4">
          <AlertEffectField
            id="workflow-player-enter"
            label="Enter"
            hint="How a clip, video or message comes on. Its time counts as part of the time on screen."
            effects={ALERT_ENTER_ANIMATIONS}
            value={cfg.animationIn}
            seconds={cfg.animationInSeconds}
            maxSeconds={WORKFLOW_PLAYER_LIMITS.animationSeconds.max}
            onChange={({ effect, seconds }) => patchConfig({ animationIn: effect, animationInSeconds: seconds })}
          />
          <AlertEffectField
            id="workflow-player-exit"
            label="Exit"
            hint="How it leaves. Its time comes on top of the time on screen."
            effects={ALERT_EXIT_ANIMATIONS}
            value={cfg.animationOut}
            seconds={cfg.animationOutSeconds}
            maxSeconds={WORKFLOW_PLAYER_LIMITS.animationSeconds.max}
            onChange={({ effect, seconds }) => patchConfig({ animationOut: effect, animationOutSeconds: seconds })}
          />
        </div>
      </InspectorSection>

      <InspectorSection title="Text" defaultOpen>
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
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1.5">
              <Label className="text-xs">Color</Label>
              <ColorPicker value={cfg.color} onChange={(color) => patchConfig({ color })} aria-label="Text color" />
            </div>
            <FontWeightSelect
              id="workflow-player-font-weight"
              className="min-w-0"
              triggerClassName="w-full"
              value={cfg.fontWeight}
              onValueChange={(fontWeight) => patchConfig({ fontWeight })}
            />
          </div>
          <SwitchField
            id="workflow-player-shadow"
            label="Text shadow"
            checked={cfg.textShadow}
            onCheckedChange={(textShadow) => patchConfig({ textShadow })}
          />
          <SliderField
            id="workflow-player-background-opacity"
            label="Background"
            unit="%"
            hint="A box behind the text. 0% is no box."
            value={Math.round(cfg.backgroundOpacity * 100)}
            min={0}
            max={100}
            onChange={(opacity) => patchConfig({ backgroundOpacity: opacity / 100 })}
          />
          <InspectorReveal show={cfg.backgroundOpacity > 0} marginTop={0}>
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label className="text-xs">Background color</Label>
                <ColorPicker
                  value={cfg.backgroundColor}
                  onChange={(backgroundColor) => patchConfig({ backgroundColor })}
                  aria-label="Background color"
                />
              </div>
              <SliderField
                id="workflow-player-background-rounding"
                label="Rounded corners"
                unit="%"
                value={cfg.backgroundRounding}
                min={WORKFLOW_PLAYER_LIMITS.rounding.min}
                max={WORKFLOW_PLAYER_LIMITS.rounding.max}
                onChange={(backgroundRounding) => patchConfig({ backgroundRounding })}
              />
            </div>
          </InspectorReveal>
        </div>
      </InspectorSection>

      <InspectorSection title="Clips, videos and pictures">
        <SliderField
          id="workflow-player-media-rounding"
          label="Rounded corners"
          unit="%"
          value={cfg.mediaRounding}
          min={WORKFLOW_PLAYER_LIMITS.rounding.min}
          max={WORKFLOW_PLAYER_LIMITS.rounding.max}
          onChange={(mediaRounding) => patchConfig({ mediaRounding })}
        />
      </InspectorSection>
    </div>
  );
}
