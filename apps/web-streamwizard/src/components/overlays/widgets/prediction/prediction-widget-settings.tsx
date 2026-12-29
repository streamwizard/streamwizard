"use client";

import { Flag, Lock, Swords, Trophy, TrendingUp, Undo2 } from "lucide-react";
import {
  PREDICTION_RESET_BROWSER_EVENT,
  applyPredictionFrame,
  isDemoPredictionFrame,
  normalizePredictionWidgetConfig,
  seedPrediction,
  type FetchedPrediction,
  type PredictionWidgetItemConfig,
  type PredictionWidgetState,
} from "@repo/ui/overlay";
import { SwitchField } from "@/components/overlays/inspector-fields/switch-field";
import type { OverlayInspectorAppendProps } from "@/components/overlays/registry/overlay-widget-registry.types";
import type { PollLookLabels } from "@/components/overlays/widgets/shared/poll-look-sections";
import { twitchAccount, useTwitchWidgetFeed, type TwitchAccountBody } from "@/components/overlays/widgets/shared/use-twitch-widget-feed";
import { VoteSettings } from "@/components/overlays/widgets/shared/vote-settings";
import type { WidgetTest } from "@/components/overlays/widgets/shared/widget-test-buttons";

interface PredictionBody extends TwitchAccountBody {
  prediction?: FetchedPrediction | null;
}

/**
 * The channel's prediction for the "On Twitch now" line: fetched once, then
 * kept current from the scene's WS room, the same frames the canvas widget
 * reads. The test prediction is left out; it isn't on Twitch. `testing` says
 * one reached the canvas, so the panel can offer to go back to the real data.
 */
const PREDICTION_FEED = {
  resource: "prediction",
  ready: twitchAccount,
  empty: (): PredictionWidgetState => null,
  seed: (prev: PredictionWidgetState, body: PredictionBody) => seedPrediction(prev, body.prediction ?? null),
  applyFrame: applyPredictionFrame,
  isDemoFrame: isDemoPredictionFrame,
  resetEvent: PREDICTION_RESET_BROWSER_EVENT,
};

const TESTS: readonly WidgetTest[] = [
  { label: "Start", icon: Flag, request: { type: "channel.prediction.begin" } },
  { label: "Points", icon: TrendingUp, request: { type: "channel.prediction.progress" } },
  { label: "Close call", icon: Swords, request: { type: "channel.prediction.progress", variant: "close" } },
  { label: "Lock", icon: Lock, request: { type: "channel.prediction.lock" } },
  { label: "Pick winner", icon: Trophy, request: { type: "channel.prediction.end" } },
  { label: "Refund", icon: Undo2, request: { type: "channel.prediction.end", variant: "canceled" } },
];

const LABELS: PollLookLabels = {
  widget: "Prediction",
  choice: "Outcome",
  votes: "Channel points",
  votesId: "show-points",
  countdownHint: "Time left to predict. Once it locks, this spot says Locked.",
  colorHint:
    "Each outcome gets its own color, or only the outcome in the lead stands out. Twitch allows up to 10 outcomes; most predictions use two.",
  pulse: "Flash on points",
  pulseHint: "A short flash on an outcome every time viewers put points on it.",
  celebration: "When you pick the winner",
  celebrationHint: "Plays for the winning outcome. A refund gets no celebration.",
};

export function PredictionWidgetSettings({ item, updateItem }: OverlayInspectorAppendProps) {
  const cfg = normalizePredictionWidgetConfig(item.config);
  const { response: twitch, state: prediction, testing, reset } = useTwitchWidgetFeed(PREDICTION_FEED);

  // One that is resolved or refunded isn't running any more.
  const running = prediction && prediction.endedAt === null ? prediction : null;

  function patchConfig(updates: Partial<PredictionWidgetItemConfig>) {
    updateItem(item.id, { config: { ...cfg, ...updates } });
  }

  return (
    <VoteSettings
      name="prediction"
      item={item}
      updateItem={updateItem}
      cfg={cfg}
      patchConfig={patchConfig}
      twitch={twitch}
      running={
        running && {
          title: running.title,
          state: running.status === "locked" ? "locked, waiting for your pick" : undefined,
          options: `${running.outcomes.length} outcomes`,
          total: running.outcomes.reduce((sum, o) => sum + o.points, 0),
          unit: "point",
        }
      }
      tests={TESTS}
      testing={testing}
      onReset={reset}
      labels={LABELS}
      hideAfterHint="After you pick the winner (or refund), the result stays up this long. Then the widget hides until your next prediction."
    >
      <SwitchField
        id="prediction-widget-show-locked"
        label="Stay up while locked"
        hint="After predictions close, you still have to play it out. On keeps the widget up until you pick the winner. Off hides it and brings it back for the result."
        checked={cfg.showWhileLocked}
        onCheckedChange={(showWhileLocked) => patchConfig({ showWhileLocked })}
      />
    </VoteSettings>
  );
}
