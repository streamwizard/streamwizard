"use client";

import {
  GOAL_WIDGET_ANIMATION_LABELS,
  POLL_WIDGET_ANIMATIONS_IN,
  POLL_WIDGET_ANIMATIONS_OUT,
  POLL_WIDGET_CELEBRATIONS,
  POLL_WIDGET_LIMITS,
  type PollWidgetCelebration,
  type PollWidgetItemConfig,
} from "@repo/ui/overlay";
import { ColorField } from "@/components/overlays/inspector-fields/color-field";
import { FontWeightSelect } from "@/components/overlays/inspector-fields/font-weight-select";
import { GoogleFontSelect } from "@/components/overlays/inspector-fields/google-font-select";
import { OptionSelect } from "@/components/overlays/inspector-fields/option-select";
import { SegmentedField } from "@/components/overlays/inspector-fields/segmented-field";
import { SliderField } from "@/components/overlays/inspector-fields/slider-field";
import { SwitchField } from "@/components/overlays/inspector-fields/switch-field";
import { InspectorReveal, InspectorSection } from "@/components/shared/inspector-section";

const CELEBRATION_LABELS: Record<PollWidgetCelebration, string> = {
  none: "None",
  glow: "Glow",
  confetti: "Confetti",
};

/** What the two widgets call the same things. */
export interface PollLookLabels {
  /** "Poll". */
  widget: string;
  /** One bar: "Choice". */
  choice: string;
  /** The number on a bar: "Vote count". */
  votes: string;
  /** The end of that switch's element id: "show-votes". */
  votesId: string;
  countdownHint?: string;
  colorHint: string;
  pulse: string;
  pulseHint: string;
  celebration: string;
  celebrationHint: string;
}

interface PollLookSectionsProps {
  /** Starts every field's element id. */
  idPrefix: string;
  cfg: PollWidgetItemConfig;
  patchConfig: (updates: Partial<PollWidgetItemConfig>) => void;
  labels: PollLookLabels;
}

/**
 * What to show, colors, text and motion. A prediction is drawn by the poll
 * designs, so both panels end with these same sections.
 */
export function PollLookSections({ idPrefix, cfg, patchConfig, labels }: PollLookSectionsProps) {
  const hasRadius = cfg.preset !== "donut" && cfg.preset !== "race";

  function setChoiceColor(index: number, value: string) {
    const choiceColors = [...cfg.choiceColors];
    choiceColors[index] = value;
    patchConfig({ choiceColors });
  }

  return (
    <>
      <InspectorSection title="Show" defaultOpen>
        <div className="space-y-1">
          <SwitchField
            id={`${idPrefix}-show-title`}
            label="Title"
            checked={cfg.showTitle}
            onCheckedChange={(showTitle) => patchConfig({ showTitle })}
          />
          <SwitchField
            id={`${idPrefix}-show-percent`}
            label="Percentage"
            checked={cfg.showPercent}
            onCheckedChange={(showPercent) => patchConfig({ showPercent })}
          />
          <SwitchField
            id={`${idPrefix}-${labels.votesId}`}
            label={labels.votes}
            checked={cfg.showVotes}
            onCheckedChange={(showVotes) => patchConfig({ showVotes })}
          />
          <SwitchField
            id={`${idPrefix}-show-timer`}
            label="Countdown"
            hint={labels.countdownHint}
            checked={cfg.showTimer}
            onCheckedChange={(showTimer) => patchConfig({ showTimer })}
          />
        </div>
      </InspectorSection>

      <InspectorSection title="Colors">
        <div className="space-y-4">
          <SegmentedField
            id={`${idPrefix}-color-mode`}
            label="Color"
            value={cfg.colorMode}
            options={[
              { value: "palette", label: `Each ${labels.choice.toLowerCase()}` },
              { value: "leader", label: "Leader only" },
            ]}
            hint={labels.colorHint}
            onChange={(colorMode) => patchConfig({ colorMode })}
          />
          <div className="grid grid-cols-2 gap-2">
            {cfg.colorMode === "palette" ? (
              cfg.choiceColors.map((value, i) => (
                <ColorField key={i} label={`${labels.choice} ${i + 1}`} value={value} onChange={(v) => setChoiceColor(i, v)} />
              ))
            ) : (
              <>
                <ColorField label="Leader" value={cfg.leaderColor} onChange={(leaderColor) => patchConfig({ leaderColor })} />
                <ColorField label="Others" value={cfg.otherColor} onChange={(otherColor) => patchConfig({ otherColor })} />
              </>
            )}
            <ColorField label="Track" value={cfg.trackColor} onChange={(trackColor) => patchConfig({ trackColor })} />
            <ColorField label="Text" value={cfg.textColor} onChange={(textColor) => patchConfig({ textColor })} />
          </div>
          <SliderField
            id={`${idPrefix}-track-opacity`}
            label="Track opacity"
            unit="%"
            value={Math.round(cfg.trackOpacity * 100)}
            min={0}
            max={100}
            onChange={(v) => patchConfig({ trackOpacity: v / 100 })}
          />
          <InspectorReveal show={hasRadius} marginTop={0}>
            <SliderField
              id={`${idPrefix}-radius`}
              label="Corner radius"
              unit="px"
              value={cfg.radius}
              min={POLL_WIDGET_LIMITS.radius.min}
              max={POLL_WIDGET_LIMITS.radius.max}
              onChange={(radius) => patchConfig({ radius })}
            />
          </InspectorReveal>
        </div>
      </InspectorSection>

      <InspectorSection title="Text">
        <div className="space-y-4">
          <GoogleFontSelect
            id={`${idPrefix}-font-family`}
            value={cfg.fontFamily}
            onValueChange={(fontFamily) => patchConfig({ fontFamily })}
          />
          <FontWeightSelect
            id={`${idPrefix}-font-weight`}
            triggerClassName="w-full"
            value={cfg.fontWeight}
            onValueChange={(fontWeight) => patchConfig({ fontWeight })}
          />
          <SliderField
            id={`${idPrefix}-font-size`}
            label="Font size"
            unit="px"
            value={cfg.fontSize}
            min={POLL_WIDGET_LIMITS.fontSize.min}
            max={POLL_WIDGET_LIMITS.fontSize.max}
            onChange={(fontSize) => patchConfig({ fontSize })}
          />
          <SwitchField
            id={`${idPrefix}-text-shadow`}
            label="Text shadow"
            hint="Keeps the text readable over bright game footage."
            checked={cfg.textShadow}
            onCheckedChange={(textShadow) => patchConfig({ textShadow })}
          />
        </div>
      </InspectorSection>

      <InspectorSection title="Motion">
        <div className="space-y-4">
          <SwitchField
            id={`${idPrefix}-pulse`}
            label={labels.pulse}
            hint={labels.pulseHint}
            checked={cfg.pulseOnVote}
            onCheckedChange={(pulseOnVote) => patchConfig({ pulseOnVote })}
          />
          <OptionSelect
            id={`${idPrefix}-celebration`}
            label={labels.celebration}
            value={cfg.celebration}
            options={POLL_WIDGET_CELEBRATIONS}
            labels={CELEBRATION_LABELS}
            hint={labels.celebrationHint}
            onChange={(celebration) => patchConfig({ celebration })}
          />
          <div className="grid grid-cols-2 gap-2">
            <OptionSelect
              id={`${idPrefix}-animation-in`}
              label={`${labels.widget} starts`}
              value={cfg.animationIn}
              options={POLL_WIDGET_ANIMATIONS_IN}
              labels={GOAL_WIDGET_ANIMATION_LABELS}
              onChange={(animationIn) => patchConfig({ animationIn })}
            />
            <OptionSelect
              id={`${idPrefix}-animation-out`}
              label={`${labels.widget} hides`}
              value={cfg.animationOut}
              options={POLL_WIDGET_ANIMATIONS_OUT}
              labels={GOAL_WIDGET_ANIMATION_LABELS}
              onChange={(animationOut) => patchConfig({ animationOut })}
            />
          </div>
        </div>
      </InspectorSection>
    </>
  );
}
