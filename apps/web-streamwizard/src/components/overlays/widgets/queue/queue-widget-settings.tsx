"use client";

import { ExternalLink } from "lucide-react";
import {
  GOAL_WIDGET_ANIMATION_LABELS,
  GOAL_WIDGET_ANIMATIONS_IN,
  GOAL_WIDGET_ANIMATIONS_OUT,
  QUEUE_LIVE,
  QUEUE_WIDGET_LIMITS,
  QUEUE_WIDGET_PRESET_LABELS,
  QUEUE_WIDGET_PRESET_SIZES,
  QUEUE_WIDGET_PRESETS,
  normalizeQueueWidgetConfig,
  useLiveWidgetState,
  type QueueWidgetItemConfig,
  type QueueWidgetPreset,
} from "@repo/ui/overlay";
import { Button, cn, Input, Label } from "@repo/ui";
import { ColorField } from "@/components/overlays/inspector-fields/color-field";
import { OptionSelect } from "@/components/overlays/inspector-fields/option-select";
import { SliderField } from "@/components/overlays/inspector-fields/slider-field";
import { SwitchField } from "@/components/overlays/inspector-fields/switch-field";
import type { OverlayInspectorAppendProps } from "@/components/overlays/registry/overlay-widget-registry.types";
import { DesignPicker } from "@/components/overlays/widgets/shared/design-picker";
import { TextLookFields } from "@/components/overlays/widgets/shared/text-look-fields";
import { InspectorReveal, InspectorSection } from "@/components/shared/inspector-section";
import { useOverlayStore } from "@/stores/overlay-editor-store";

const Lines = ({ first }: { first: string }) => (
  <div className="flex w-full min-w-0 flex-col gap-1">
    <div className={cn("h-1 w-4 rounded-full", first)} />
    <div className="h-1 w-full rounded-full bg-muted-foreground/50" />
    <div className="h-1 w-3/4 rounded-full bg-muted-foreground/50" />
  </div>
);

function PresetSketch({ preset }: { preset: QueueWidgetPreset }) {
  const plate = "rounded-md bg-muted-foreground/20 p-1.5";
  switch (preset) {
    case "list":
      return (
        <div className={cn("flex h-9 w-9 flex-col justify-center gap-1", plate)}>
          <Lines first="bg-primary/80" />
          <div className="h-1 w-3 rounded-full bg-primary/50" />
        </div>
      );
    case "columns":
      return (
        <div className={cn("flex w-full gap-2", plate)}>
          <Lines first="bg-primary/80" />
          <Lines first="bg-primary/50" />
        </div>
      );
    case "strip":
      return (
        <div className={cn("flex w-full items-center gap-1", plate)}>
          <div className="h-1 w-2 rounded-full bg-primary/80" />
          <div className="h-1 flex-1 rounded-full bg-muted-foreground/50" />
          <div className="h-1 w-2 rounded-full bg-primary/50" />
        </div>
      );
  }
}

/** Every word on the widget, so it can be in the streamer's own language. */
const WORDS = [
  { key: "playingLabel", label: "Above who plays now" },
  { key: "nextLabel", label: "Above who is next" },
  { key: "joinLabel", label: "After the command to join" },
  { key: "waitingLabel", label: "After the number that waits" },
] as const;

export function QueueWidgetSettings({ item, updateItem }: OverlayInspectorAppendProps) {
  const cfg = normalizeQueueWidgetConfig(item.config);
  const scene = useOverlayStore((s) => s.scene) ?? undefined;
  const { state: queue } = useLiveWidgetState(QUEUE_LIVE, { scene, isEditor: true });
  const isHidden = queue !== null && !queue.open && queue.playing.length === 0 && queue.waiting === 0;

  function patchConfig(updates: Partial<QueueWidgetItemConfig>) {
    updateItem(item.id, { config: { ...cfg, ...updates } });
  }

  return (
    <div className="space-y-6">
      <div className="space-y-3 rounded-md border border-input p-3 text-xs">
        {queue && (
          <p className="text-muted-foreground" aria-live="polite">
            {isHidden
              ? "Your queue is closed, so viewers don't see this. The names here are an example."
              : `Your queue is ${queue.open ? "open" : "closed"}. ${queue.waiting} waiting.`}
          </p>
        )}
        <Button variant="outline" size="sm" className="w-full" asChild>
          <a href="/dashboard/commands/queue" target="_blank" rel="noopener noreferrer">
            <ExternalLink />
            Go to your queue
          </a>
        </Button>
      </div>

      <InspectorSection title="Design" defaultOpen>
        <DesignPicker
          item={item}
          updateItem={updateItem}
          value={cfg.preset}
          design={(preset) => ({ ...cfg, preset })}
          presets={QUEUE_WIDGET_PRESETS}
          labels={QUEUE_WIDGET_PRESET_LABELS}
          sizes={QUEUE_WIDGET_PRESET_SIZES}
          Sketch={PresetSketch}
        />
      </InspectorSection>

      <InspectorSection title="Show" defaultOpen>
        <div className="space-y-1">
          <SwitchField id="queue-widget-playing" label="Who plays now" checked={cfg.showPlaying} onCheckedChange={(showPlaying) => patchConfig({ showPlaying })} />
          <SwitchField id="queue-widget-next" label="Who is next" checked={cfg.showNext} onCheckedChange={(showNext) => patchConfig({ showNext })} />
          <InspectorReveal show={cfg.showNext} marginTop={4}>
            <SliderField
              id="queue-widget-next-count"
              label="How many names"
              value={cfg.nextCount}
              min={QUEUE_WIDGET_LIMITS.nextCount.min}
              max={QUEUE_WIDGET_LIMITS.nextCount.max}
              onChange={(nextCount) => patchConfig({ nextCount })}
            />
          </InspectorReveal>
          <SwitchField id="queue-widget-waiting" label="How many wait" checked={cfg.showWaiting} onCheckedChange={(showWaiting) => patchConfig({ showWaiting })} />
          <SwitchField
            id="queue-widget-join"
            label="How to join"
            hint="The command viewers type in your chat. Only while the queue is open."
            checked={cfg.showJoin}
            onCheckedChange={(showJoin) => patchConfig({ showJoin })}
          />
        </div>
      </InspectorSection>

      <InspectorSection title="Words">
        <div className="space-y-4">
          {WORDS.map(({ key, label }) => (
            <div key={key} className="space-y-1.5">
              <Label htmlFor={`queue-widget-${key}`} className="text-xs">
                {label}
              </Label>
              <Input
                id={`queue-widget-${key}`}
                value={cfg[key]}
                maxLength={QUEUE_WIDGET_LIMITS.label}
                onChange={(e) => patchConfig({ [key]: e.target.value })}
              />
            </div>
          ))}
        </div>
      </InspectorSection>

      <InspectorSection title="Colors">
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <ColorField label="Accent" value={cfg.accentColor} onChange={(accentColor) => patchConfig({ accentColor })} />
            <ColorField label="Text" value={cfg.textColor} onChange={(textColor) => patchConfig({ textColor })} />
            <ColorField label="Background" value={cfg.backgroundColor} onChange={(backgroundColor) => patchConfig({ backgroundColor })} />
          </div>
          <SliderField
            id="queue-widget-background-opacity"
            label="Background opacity"
            unit="%"
            value={Math.round(cfg.backgroundOpacity * 100)}
            min={0}
            max={100}
            onChange={(value) => patchConfig({ backgroundOpacity: value / 100 })}
          />
          <SliderField
            id="queue-widget-radius"
            label="Corner radius"
            unit="px"
            value={cfg.radius}
            min={QUEUE_WIDGET_LIMITS.radius.min}
            max={QUEUE_WIDGET_LIMITS.radius.max}
            onChange={(radius) => patchConfig({ radius })}
          />
        </div>
      </InspectorSection>

      <InspectorSection title="Text">
        <TextLookFields idPrefix="queue-widget" cfg={cfg} size={QUEUE_WIDGET_LIMITS.fontSize} onChange={patchConfig} />
      </InspectorSection>

      <InspectorSection title="Motion">
        <div className="grid grid-cols-2 gap-2">
          <OptionSelect
            id="queue-widget-animation-in"
            label="Comes in"
            value={cfg.animationIn}
            options={GOAL_WIDGET_ANIMATIONS_IN}
            labels={GOAL_WIDGET_ANIMATION_LABELS}
            onChange={(animationIn) => patchConfig({ animationIn })}
          />
          <OptionSelect
            id="queue-widget-animation-out"
            label="Goes away"
            value={cfg.animationOut}
            options={GOAL_WIDGET_ANIMATIONS_OUT}
            labels={GOAL_WIDGET_ANIMATION_LABELS}
            onChange={(animationOut) => patchConfig({ animationOut })}
          />
        </div>
      </InspectorSection>
    </div>
  );
}
