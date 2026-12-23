"use client";

import { usePathname } from "next/navigation";
import { ExternalLink, Flag, Loader2, Lock, Swords, Trophy, TrendingUp, Undo2 } from "lucide-react";
import { Button, Input, Label } from "@repo/ui";
import {
  POLL_WIDGET_LIMITS,
  PREDICTION_RESET_BROWSER_EVENT,
  applyPredictionFrame,
  isDemoPredictionFrame,
  normalizePredictionWidgetConfig,
  seedPrediction,
  type FetchedPrediction,
  type PredictionWidgetItemConfig,
  type PredictionWidgetState,
} from "@repo/ui/overlay";
import { InspectorSection } from "@/components/shared/inspector-section";
import { SliderField } from "@/components/overlays/inspector-fields/slider-field";
import { SwitchField } from "@/components/overlays/inspector-fields/switch-field";
import { TwitchConnectButton } from "@/components/shared/twitch/twitch-scope-banner";
import type { OverlayInspectorAppendProps } from "@/components/overlays/registry/overlay-widget-registry.types";
import { PollDesignSection } from "@/components/overlays/widgets/shared/poll-design-section";
import { PollLookSections, type PollLookLabels } from "@/components/overlays/widgets/shared/poll-look-sections";
import { twitchAccount, useTwitchWidgetFeed, type TwitchAccountBody } from "@/components/overlays/widgets/shared/use-twitch-widget-feed";
import { WidgetTestButtons, type WidgetTest } from "@/components/overlays/widgets/shared/widget-test-buttons";

/**
 * Predictions are started on Twitch, from Stream Manager's quick actions (or
 * /prediction in chat). Without a login, the dashboard home.
 */
function twitchPredictionsUrl(login: string | null): string {
  if (!login) return "https://dashboard.twitch.tv/";
  return `https://dashboard.twitch.tv/u/${encodeURIComponent(login)}/stream-manager`;
}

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

const numberFormat = new Intl.NumberFormat();

export function PredictionWidgetSettings({ item, updateItem }: OverlayInspectorAppendProps) {
  const cfg = normalizePredictionWidgetConfig(item.config);
  const pathname = usePathname();
  const { response: twitch, state: prediction, testing, reset } = useTwitchWidgetFeed(PREDICTION_FEED);

  // One that is resolved or refunded isn't running any more.
  const running = prediction && prediction.endedAt === null ? prediction : null;
  const runningPoints = running ? running.outcomes.reduce((sum, o) => sum + o.points, 0) : 0;

  function patchConfig(updates: Partial<PredictionWidgetItemConfig>) {
    updateItem(item.id, { config: { ...cfg, ...updates } });
  }

  return (
    <div className="space-y-6">
      <div className="space-y-3 rounded-md border border-input p-3 text-xs">
        {twitch.status === "loading" ? (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            Checking for a prediction on Twitch…
          </p>
        ) : twitch.status === "failed" ? (
          <p className="text-muted-foreground">
            Couldn&apos;t reach Twitch just now. The widget still updates live when you start a prediction.
          </p>
        ) : twitch.missingScope ? (
          <div className="space-y-2">
            <p>
              StreamWizard needs permission to read your predictions. One quick trip to Twitch and the
              widget picks them up.
            </p>
            <TwitchConnectButton feature="base" next={pathname ?? "/dashboard"} className="w-full" />
          </div>
        ) : running ? (
          <div className="space-y-0.5">
            <p className="text-muted-foreground">
              On Twitch now{running.status === "locked" ? " · locked, waiting for your pick" : ""}
            </p>
            {running.title && <p className="font-medium">{running.title}</p>}
            <p className="tabular-nums text-muted-foreground">
              {running.outcomes.length} outcomes · {numberFormat.format(runningPoints)}{" "}
              {runningPoints === 1 ? "point" : "points"}
            </p>
          </div>
        ) : (
          <p className="text-muted-foreground">
            No prediction running. Start one on Twitch and it shows up here on its own.
          </p>
        )}
        <Button variant="outline" size="sm" className="w-full" asChild>
          <a
            href={twitchPredictionsUrl(twitch.status === "ready" ? twitch.login : null)}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink />
            Start a prediction on Twitch
          </a>
        </Button>
      </div>

      <WidgetTestButtons tests={TESTS} testing={testing} onReset={reset} resetLabel="Back to your Twitch prediction" />

      <PollDesignSection item={item} updateItem={updateItem} cfg={cfg} />

      <InspectorSection title="Prediction" defaultOpen>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="prediction-widget-title" className="text-xs">
              Title
            </Label>
            <Input
              id="prediction-widget-title"
              value={cfg.title}
              maxLength={POLL_WIDGET_LIMITS.title}
              placeholder={running?.title || "Uses your prediction's question from Twitch"}
              onChange={(e) => patchConfig({ title: e.target.value })}
            />
          </div>
          <SwitchField
            id="prediction-widget-show-locked"
            label="Stay up while locked"
            hint="After predictions close, you still have to play it out. On keeps the widget up until you pick the winner. Off hides it and brings it back for the result."
            checked={cfg.showWhileLocked}
            onCheckedChange={(showWhileLocked) => patchConfig({ showWhileLocked })}
          />
          <SliderField
            id="prediction-widget-hide-after"
            label="Show the result for"
            unit="s"
            value={cfg.hideAfterSeconds}
            min={POLL_WIDGET_LIMITS.hideAfterSeconds.min}
            max={POLL_WIDGET_LIMITS.hideAfterSeconds.max}
            hint="After you pick the winner (or refund), the result stays up this long. Then the widget hides until your next prediction."
            onChange={(hideAfterSeconds) => patchConfig({ hideAfterSeconds })}
          />
        </div>
      </InspectorSection>

      <PollLookSections idPrefix="prediction-widget" cfg={cfg} patchConfig={patchConfig} labels={LABELS} />
    </div>
  );
}
