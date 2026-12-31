import "server-only";

import type { TwitchScopeFeature } from "@repo/schemas/twitch-scopes";
import { type ChatTimer, listChatTimers } from "@repo/supabase/queries/commands/chat-timers";
import { getLiveStreamOfUser } from "@repo/supabase/queries/stream/live-status";
import { getTwitchScopes } from "@repo/supabase/queries/twitch/scopes";
import { missingScopesForStep, scopeSetsFor } from "@repo/workflows/catalog/scopes";
import { twitchAnnouncement } from "@repo/workflows/catalog/twitch";
import type { KnownValues } from "@repo/workflows/definition/saved-values";
import type { AuthContext } from "@/lib/auth";
import { TAB_COMMANDS } from "@/lib/commands/ready-made";
import { type TimerStatus, timerStatus } from "@/lib/commands/timers";
import { type CommandItem, loadChannelValues, loadReadyMade } from "./load";

export type TimerItem = { timer: ChatTimer; status: TimerStatus | null };

export type TimersPageData = {
  timers: TimerItem[];
  isLive: boolean;
  /** `!timer`, for its switch. */
  commands: CommandItem[];
  channelValues: KnownValues["channel"];
  /** What to ask at Twitch before a message can be highlighted. Empty when that is allowed. */
  toHighlight: (TwitchScopeFeature | "base")[];
};

export async function loadTimersPage(ctx: AuthContext): Promise<TimersPageData> {
  const [timers, stream, commands, channelValues, granted] = await Promise.all([
    listChatTimers(ctx.supabase, ctx.user.id),
    getLiveStreamOfUser(ctx.supabase, ctx.user.id),
    loadReadyMade(ctx, TAB_COMMANDS.Timers),
    loadChannelValues(ctx),
    getTwitchScopes(ctx.supabase),
  ]);
  const now = Date.now();
  return {
    timers: timers.map((timer) => ({ timer, status: timerStatus(timer, stream, now) })),
    isLive: stream !== null,
    commands,
    channelValues,
    toHighlight: scopeSetsFor(missingScopesForStep(twitchAnnouncement.type, granted)),
  };
}
