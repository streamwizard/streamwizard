"use client";

import { Flag, Swords, Trophy, TrendingUp } from "lucide-react";
import {
  POLL_RESET_BROWSER_EVENT,
  applyPollFrame,
  isDemoPollFrame,
  normalizePollWidgetConfig,
  seedPoll,
  type FetchedPoll,
  type PollWidgetItemConfig,
  type PollWidgetState,
} from "@repo/ui/overlay";
import type { OverlayInspectorAppendProps } from "@/components/overlays/registry/overlay-widget-registry.types";
import type { PollLookLabels } from "@/components/overlays/widgets/shared/poll-look-sections";
import { twitchAccount, useTwitchWidgetFeed, type TwitchAccountBody } from "@/components/overlays/widgets/shared/use-twitch-widget-feed";
import { VoteSettings } from "@/components/overlays/widgets/shared/vote-settings";
import type { WidgetTest } from "@/components/overlays/widgets/shared/widget-test-buttons";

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

export function PollWidgetSettings({ item, updateItem }: OverlayInspectorAppendProps) {
  const cfg = normalizePollWidgetConfig(item.config);
  const { response: twitch, state: poll, testing, reset } = useTwitchWidgetFeed(POLL_FEED);

  // A closed poll isn't running any more.
  const active = poll && poll.endedAt === null ? poll : null;

  function patchConfig(updates: Partial<PollWidgetItemConfig>) {
    updateItem(item.id, { config: { ...cfg, ...updates } });
  }

  return (
    <VoteSettings
      name="poll"
      item={item}
      updateItem={updateItem}
      cfg={cfg}
      patchConfig={patchConfig}
      twitch={twitch}
      running={
        active && {
          title: active.title,
          options: `${active.choices.length} choices`,
          total: active.choices.reduce((sum, c) => sum + c.votes, 0),
          unit: "vote",
        }
      }
      tests={TESTS}
      testing={testing}
      onReset={reset}
      labels={LABELS}
      hideAfterHint="After the poll closes, the winner stays up this long. Then the widget hides until your next poll."
    />
  );
}
