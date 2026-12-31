import { findCommand, readCommand } from "@repo/commands/match";
import { type CommandResult, createCommandRunner } from "@repo/commands/run";
import { type Command, commandsFromRows } from "@repo/commands/schema";
import type { ChannelChatMessageEvent } from "@repo/schemas/eventsub/chat";
import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { supabase } from "@repo/supabase";
import { listChatCommands } from "@repo/supabase/queries/commands/chat-commands";
import { resolveBroadcasterUserId } from "@repo/supabase/queries/users/broadcaster-user";
import { TtlCache } from "@repo/ttl-cache";
import { STREAMWIZARD_BOT_USER_ID, TwitchApi } from "@repo/twitch-api";
import { commandUsed } from "@repo/workflows/events/command";
import { typedText } from "@repo/workflows/events/twitch";
import type { NeutralEventOf } from "@repo/workflows/events/types";
import { recordChatCommand } from "@/functions/trackChatCommand";
import { userStateService, viewerStateService } from "@/lib/user-state-service";
import { queueDesk } from "@/modules/queue/queue";
import { workflowIntake } from "@/modules/workflows/live";
import { commandUses } from "./uses";

/**
 * Commands change only when the streamer edits them, but every chat message
 * that starts with "!" asks for them, commands for other bots included. A
 * change drops them at once (changes-feed.ts); this is for when that push got
 * lost. An account without commands is remembered too.
 */
const COMMANDS_MS = 60_000;

/**
 * Twitch can deliver a chat message more than once (after a reconnect, for
 * example) and asks receivers to ignore ids they have seen. Ten minutes is
 * the age past which it tells receivers to drop a notification anyway.
 */
const SEEN_MS = 10 * 60_000;

const commands = new TtlCache<Command[]>({ ttlMs: COMMANDS_MS });
const seen = new TtlCache<true>({ ttlMs: SEEN_MS, maxEntries: 50_000 });
// Twitch or the database being away goes wrong for every command at once.
const mayReport = createReportThrottle({ intervalMs: 10 * 60_000 });

const run = createCommandRunner({
  twitch: (broadcasterId) => new TwitchApi(broadcasterId),
  channelValues: userStateService,
  viewerValues: viewerStateService,
});

function toChatEvent(message: ChannelChatMessageEvent, command: string, args: string): NeutralEventOf<"stream.chat_message"> {
  return {
    id: message.message_id,
    type: "stream.chat_message",
    provider: "twitch",
    broadcasterId: message.broadcaster_user_id,
    occurredAt: new Date().toISOString(),
    data: {
      user: { id: message.chatter_user_id, login: message.chatter_user_login, name: message.chatter_user_name },
      messageId: message.message_id,
      text: typedText(message),
      command: `!${command}`,
      args,
      badges: message.badges.map((badge) => ({ setId: badge.set_id, id: badge.id, info: badge.info })),
      isReply: Boolean(message.reply),
      sourceBroadcasterId: message.source_broadcaster_user_id ?? null,
    },
  };
}

/** What people type to get in the queue: the streamer can give it another name. */
const joinName = (all: readonly Command[]): string => `!${all.find(({ builtin }) => builtin === "join")?.names[0] ?? "join"}`;

/**
 * Answers a "!command" in chat. Whoever may not use it, or is too soon, gets
 * no answer: chat would be full of them. In a shared chat every channel gets
 * the message; one from another channel only counts when the command allows it.
 */
export async function handleChatCommand(message: ChannelChatMessageEvent, twitchApi: Pick<TwitchApi, "chat">): Promise<void> {
  const typed = readCommand(typedText(message));
  if (!typed || message.chatter_user_id === STREAMWIZARD_BOT_USER_ID) return;

  const broadcasterId = message.broadcaster_user_id;
  let command: Command | null = null;
  let result: CommandResult;
  let hasStarted = true;
  try {
    const userId = await resolveBroadcasterUserId(supabase, broadcasterId);
    if (!userId) return;
    const all = (await commands.fetch(userId, async () => commandsFromRows(await listChatCommands(supabase, userId)))) ?? [];
    command = findCommand(all, "twitch", typed.name);
    if (!command || seen.get(message.message_id)) return;
    seen.set(message.message_id, true);

    result = await run({
      command,
      all,
      userId,
      broadcasterId,
      person: { platform: "twitch", name: message.chatter_user_name, message: toChatEvent(message, typed.name, typed.text) },
      personId: message.chatter_user_id,
      text: typed.text,
    });
    if (result.kind === "answer" && result.start) {
      const { workflowId, user, cooldown, giveBack } = result.start;
      if (!user || !workflowIntake) return;
      const event = commandUsed({
        platform: "twitch",
        workflowId,
        user,
        broadcasterId,
        useId: message.message_id,
        at: new Date(),
        command: typed.name,
        text: typed.text,
        cooldown,
      });
      // It says why it couldn't by itself.
      hasStarted = await workflowIntake.handIn(userId, event);
      if (!hasStarted) giveBack();
    }
    if (result.kind === "answer" && result.does) {
      await queueDesk.use(
        result.does,
        {
          userId,
          broadcasterId,
          viewer: { id: message.chatter_user_id, name: message.chatter_user_name },
          // Founders have their own badge in place of the one for subscribers.
          isSubscriber: message.badges.some(({ set_id }) => set_id === "subscriber" || set_id === "founder"),
          text: typed.text,
          messageId: message.message_id,
          twitchApi,
        },
        joinName(all),
      );
    }
  } catch (error) {
    if (mayReport(errorFingerprint(error))) reportError(error, "chat-commands.run", { broadcasterId, command: command?.builtin ?? "custom" });
    return;
  }
  if (result.kind !== "answer" || !hasStarted || !(result.text || result.start || result.does)) return;

  recordChatCommand(broadcasterId, command.builtin ? "default" : "custom", `!${command.builtin ?? typed.name}`);
  commandUses.record(command.id, "twitch");
  if (!result.text) return;
  await twitchApi.chat.sendMessage({ message: result.text, replyToMessageId: message.message_id });
}

/** Reads this account's commands again at the next one, or everybody's without an account. */
export function forgetCommands(userId?: string): void {
  if (userId) commands.delete(userId);
  else commands.clear();
}

/** For tests. */
export function resetChatCommands(): void {
  commands.clear();
  seen.clear();
}
