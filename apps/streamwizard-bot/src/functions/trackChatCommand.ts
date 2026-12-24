import { createEventCounter } from "@repo/posthog/event-counter";
import { trackServer } from "@repo/posthog/server";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { supabase } from "@repo/supabase";
import { reportBroadcasterError } from "@repo/supabase/queries/users/broadcaster-error";
import { resolveBroadcasterUserId } from "@repo/supabase/queries/users/broadcaster-user";

/*
 * Counts chat commands the bot answered, per channel.
 *
 * Chat is the one place where an event per use would be a mistake: a popular
 * command in a busy channel fires hundreds of times an hour. So uses are
 * added up and sent as one event per channel and command every five minutes,
 * carrying the count. The totals stay exact; only the timing is coarse.
 *
 * Filed under the channel owner's account. Nothing about who typed it.
 */

export type ChatCommandType = "custom" | "default";

type ChatCommand = { broadcasterId: string; commandType: ChatCommandType; command: string | null };

export function createChatCommandCounter(options: {
  send: (used: ChatCommand & { count: number }) => void | Promise<void>;
  now?: () => number;
}) {
  const counter = createEventCounter<ChatCommand>(options);
  return {
    start: counter.start,
    flush: counter.flush,
    /**
     * `command` is kept for our own default commands only. A custom command's
     * name is something the streamer typed, and there is no end to them.
     */
    record(broadcasterId: string, commandType: ChatCommandType, command: string) {
      counter.record({ broadcasterId, commandType, command: commandType === "default" ? command : null });
    },
  };
}

// One database failure hits every open window. Once an hour per error.
const allowReport = createReportThrottle({ intervalMs: 60 * 60 * 1000 });

const counter = createChatCommandCounter({
  async send(used) {
    try {
      const userId = await resolveBroadcasterUserId(supabase, used.broadcasterId);
      if (!userId) return;
      // No browser is behind a chat command, so PostHog files these under
      // "Automation"; charts on them must not use the bot filter.
      trackServer(userId, "chat_command_used", {
        command_type: used.commandType,
        ...(used.command ? { command: used.command } : {}),
        count: used.count,
      });
    } catch (error) {
      if (allowReport(errorFingerprint(error))) {
        reportBroadcasterError(supabase, error, "chat-command.tracking", used.broadcasterId);
      }
    }
  },
});

counter.start();

export function recordChatCommand(broadcasterId: string, commandType: ChatCommandType, command: string): void {
  counter.record(broadcasterId, commandType, command);
}

/** For shutdown: send what has been counted so far, or it is lost with the process. */
export function flushChatCommands(): Promise<void> {
  return counter.flush(true);
}
