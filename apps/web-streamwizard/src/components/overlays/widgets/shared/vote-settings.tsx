"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { ExternalLink, Loader2 } from "lucide-react";
import { Button, Input, Label } from "@repo/ui";
import { POLL_WIDGET_LIMITS, type PollWidgetItemConfig } from "@repo/ui/overlay";
import { InspectorSection } from "@/components/shared/inspector-section";
import { SliderField } from "@/components/overlays/inspector-fields/slider-field";
import { TwitchConnectButton } from "@/components/shared/twitch/twitch-scope-banner";
import type { OverlayInspectorAppendProps } from "@/components/overlays/registry/overlay-widget-registry.types";
import { PollDesignSection } from "@/components/overlays/widgets/shared/poll-design-section";
import { PollLookSections, type PollLookLabels } from "@/components/overlays/widgets/shared/poll-look-sections";
import type { twitchAccount, TwitchAssetResponse } from "@/components/overlays/widgets/shared/use-twitch-widget-feed";
import { WidgetTestButtons, type WidgetTest } from "@/components/overlays/widgets/shared/widget-test-buttons";

/**
 * Polls and predictions are started on Twitch, from Stream Manager's quick
 * actions (or a command in chat). Without a login, the dashboard home.
 */
function streamManagerUrl(login: string | null): string {
  if (!login) return "https://dashboard.twitch.tv/";
  return `https://dashboard.twitch.tv/u/${encodeURIComponent(login)}/stream-manager`;
}

const numberFormat = new Intl.NumberFormat();

/** The poll or prediction that runs on Twitch right now. */
export interface RunningVote {
  title: string;
  /** Follows "On Twitch now". */
  state?: string;
  /** "3 choices". */
  options: string;
  total: number;
  /** What the total counts: "vote". */
  unit: string;
}

interface VoteSettingsProps extends Pick<OverlayInspectorAppendProps, "item" | "updateItem"> {
  /** "poll": names the widget in the panel's own sentences and starts its element ids. */
  name: "poll" | "prediction";
  cfg: PollWidgetItemConfig;
  patchConfig: (updates: Partial<PollWidgetItemConfig>) => void;
  twitch: TwitchAssetResponse<ReturnType<typeof twitchAccount>>;
  running: RunningVote | null;
  tests: readonly WidgetTest[];
  testing: boolean;
  onReset: () => void;
  labels: PollLookLabels;
  hideAfterHint: string;
  /** Fields between the title and "Show the result for". */
  children?: ReactNode;
}

/**
 * The settings panel of the poll and the prediction widget. A prediction is
 * drawn by the poll designs and starts on Twitch the same way, so the panels
 * differ only in their words and the fields given as children.
 */
export function VoteSettings({
  item,
  updateItem,
  name,
  cfg,
  patchConfig,
  twitch,
  running,
  tests,
  testing,
  onReset,
  labels,
  hideAfterHint,
  children,
}: VoteSettingsProps) {
  const pathname = usePathname();
  const idPrefix = `${name}-widget`;

  return (
    <div className="space-y-6">
      <div className="space-y-3 rounded-md border border-input p-3 text-xs">
        {twitch.status === "loading" ? (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            Checking for a {name} on Twitch…
          </p>
        ) : twitch.status === "failed" ? (
          <p className="text-muted-foreground">
            Couldn&apos;t reach Twitch just now. The widget still updates live when you start a {name}.
          </p>
        ) : twitch.missingScope ? (
          <div className="space-y-2">
            <p>
              StreamWizard needs permission to read your {name}s. One quick trip to Twitch and the widget
              picks them up.
            </p>
            <TwitchConnectButton feature="base" next={pathname ?? "/dashboard"} className="w-full" />
          </div>
        ) : running ? (
          <div className="space-y-0.5">
            <p className="text-muted-foreground">
              On Twitch now{running.state ? ` · ${running.state}` : ""}
            </p>
            {running.title && <p className="font-medium">{running.title}</p>}
            <p className="tabular-nums text-muted-foreground">
              {running.options} · {numberFormat.format(running.total)} {running.unit}
              {running.total === 1 ? "" : "s"}
            </p>
          </div>
        ) : (
          <p className="text-muted-foreground">
            No {name} running. Start one on Twitch and it shows up here on its own.
          </p>
        )}
        <Button variant="outline" size="sm" className="w-full" asChild>
          <a
            href={streamManagerUrl(twitch.status === "ready" ? twitch.login : null)}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink />
            Start a {name} on Twitch
          </a>
        </Button>
      </div>

      <WidgetTestButtons tests={tests} testing={testing} onReset={onReset} resetLabel={`Back to your Twitch ${name}`} />

      <PollDesignSection item={item} updateItem={updateItem} cfg={cfg} />

      <InspectorSection title={labels.widget} defaultOpen>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-title`} className="text-xs">
              Title
            </Label>
            <Input
              id={`${idPrefix}-title`}
              value={cfg.title}
              maxLength={POLL_WIDGET_LIMITS.title}
              placeholder={running?.title || `Uses your ${name}'s question from Twitch`}
              onChange={(e) => patchConfig({ title: e.target.value })}
            />
          </div>
          {children}
          <SliderField
            id={`${idPrefix}-hide-after`}
            label="Show the result for"
            unit="s"
            value={cfg.hideAfterSeconds}
            min={POLL_WIDGET_LIMITS.hideAfterSeconds.min}
            max={POLL_WIDGET_LIMITS.hideAfterSeconds.max}
            hint={hideAfterHint}
            onChange={(hideAfterSeconds) => patchConfig({ hideAfterSeconds })}
          />
        </div>
      </InspectorSection>

      <PollLookSections idPrefix={idPrefix} cfg={cfg} patchConfig={patchConfig} labels={labels} />
    </div>
  );
}
