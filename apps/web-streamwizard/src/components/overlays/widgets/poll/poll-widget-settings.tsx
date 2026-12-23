"use client";

import { usePathname } from "next/navigation";
import { ExternalLink, Flag, Loader2, Swords, Trophy, TrendingUp } from "lucide-react";
import { Button, Input, Label } from "@repo/ui";
import {
  POLL_RESET_BROWSER_EVENT,
  POLL_WIDGET_LIMITS,
  applyPollFrame,
  isDemoPollFrame,
  normalizePollWidgetConfig,
  seedPoll,
  type FetchedPoll,
  type PollWidgetItemConfig,
  type PollWidgetState,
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
 * Polls are started on Twitch, from Stream Manager's quick actions (or /poll
 * in chat). Without a login, the dashboard home.
 */
function twitchPollsUrl(login: string | null): string {
  if (!login) return "https://dashboard.twitch.tv/";
  return `https://dashboard.twitch.tv/u/${encodeURIComponent(login)}/stream-manager`;
}

interface PollBody extends TwitchAccountBody {
  poll?: FetchedPoll | null;
}

/**
 * The channel's poll for the "On Twitch now" line: fetched once, then kept
 * current from the scene's WS room, the same frames the canvas widget reads.
 * The test poll is left out; it isn't on Twitch. `testing` says one reached
 * the canvas, so the panel can offer to go back to the real data.
 */
const POLL_FEED = {
  resource: "poll",
  ready: twitchAccount,
  empty: (): PollWidgetState => null,
  seed: (prev: PollWidgetState, body: PollBody) => seedPoll(prev, body.poll ?? null),
  applyFrame: applyPollFrame,
  isDemoFrame: isDemoPollFrame,
  resetEvent: POLL_RESET_BROWSER_EVENT,
};

const TESTS: readonly WidgetTest[] = [
  { label: "Start", icon: Flag, request: { type: "channel.poll.begin" } },
  { label: "Votes", icon: TrendingUp, request: { type: "channel.poll.progress" } },
  { label: "Close race", icon: Swords, request: { type: "channel.poll.progress", variant: "close" } },
  { label: "End", icon: Trophy, request: { type: "channel.poll.end" } },
];

const LABELS: PollLookLabels = {
  widget: "Poll",
  choice: "Choice",
  votes: "Vote count",
  votesId: "show-votes",
  colorHint: "Each choice gets its own color, or only the choice in the lead stands out.",
  pulse: "Flash on votes",
  pulseHint: "A short flash on a choice every time it gets votes.",
  celebration: "When the poll closes",
  celebrationHint: "Plays when there's a clear winner. A tie gets no celebration.",
};

const numberFormat = new Intl.NumberFormat();

export function PollWidgetSettings({ item, updateItem }: OverlayInspectorAppendProps) {
  const cfg = normalizePollWidgetConfig(item.config);
  const pathname = usePathname();
  const { response: twitch, state: poll, testing, reset } = useTwitchWidgetFeed(POLL_FEED);

  // A closed poll isn't running any more.
  const active = poll && poll.endedAt === null ? poll : null;
  const activeVotes = active ? active.choices.reduce((sum, c) => sum + c.votes, 0) : 0;

  function patchConfig(updates: Partial<PollWidgetItemConfig>) {
    updateItem(item.id, { config: { ...cfg, ...updates } });
  }

  return (
    <div className="space-y-6">
      <div className="space-y-3 rounded-md border border-input p-3 text-xs">
        {twitch.status === "loading" ? (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            Checking for a poll on Twitch…
          </p>
        ) : twitch.status === "failed" ? (
          <p className="text-muted-foreground">
            Couldn&apos;t reach Twitch just now. The widget still updates live when you start a poll.
          </p>
        ) : twitch.missingScope ? (
          <div className="space-y-2">
            <p>
              StreamWizard needs permission to read your polls. One quick trip to Twitch and the widget
              picks them up.
            </p>
            <TwitchConnectButton feature="base" next={pathname ?? "/dashboard"} className="w-full" />
          </div>
        ) : active ? (
          <div className="space-y-0.5">
            <p className="text-muted-foreground">On Twitch now</p>
            {active.title && <p className="font-medium">{active.title}</p>}
            <p className="tabular-nums text-muted-foreground">
              {active.choices.length} choices · {numberFormat.format(activeVotes)}{" "}
              {activeVotes === 1 ? "vote" : "votes"}
            </p>
          </div>
        ) : (
          <p className="text-muted-foreground">
            No poll running. Start one on Twitch and it shows up here on its own.
          </p>
        )}
        <Button variant="outline" size="sm" className="w-full" asChild>
          <a
            href={twitchPollsUrl(twitch.status === "ready" ? twitch.login : null)}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink />
            Start a poll on Twitch
          </a>
        </Button>
      </div>

      <WidgetTestButtons tests={TESTS} testing={testing} onReset={reset} resetLabel="Back to your Twitch poll" />

      <PollDesignSection item={item} updateItem={updateItem} cfg={cfg} />

      <InspectorSection title="Poll" defaultOpen>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="poll-widget-title" className="text-xs">
              Title
            </Label>
            <Input
              id="poll-widget-title"
              value={cfg.title}
              maxLength={POLL_WIDGET_LIMITS.title}
              placeholder={active?.title || "Uses your poll's question from Twitch"}
              onChange={(e) => patchConfig({ title: e.target.value })}
            />
          </div>
          <SliderField
            id="poll-widget-hide-after"
            label="Show the result for"
            unit="s"
            value={cfg.hideAfterSeconds}
            min={POLL_WIDGET_LIMITS.hideAfterSeconds.min}
            max={POLL_WIDGET_LIMITS.hideAfterSeconds.max}
            hint="After the poll closes, the winner stays up this long. Then the widget hides until your next poll."
            onChange={(hideAfterSeconds) => patchConfig({ hideAfterSeconds })}
          />
        </div>
      </InspectorSection>

      <PollLookSections idPrefix="poll-widget" cfg={cfg} patchConfig={patchConfig} labels={LABELS} />
    </div>
  );
}
