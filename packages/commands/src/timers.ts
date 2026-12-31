import { TIMER_LIMITS } from "@repo/schemas/chat-timers";
import type { ChatTimer, ChatTimerValues } from "@repo/supabase/queries/commands/chat-timers";
import { templatePaths } from "@repo/workflows/variables/resolve";
import { stateKeyOf } from "@repo/workflows/variables/state-paths";
import { z } from "zod";
import { type CommandValue, refuseUnreadValue } from "./values";

/**
 * Timers: messages the bot says in Twitch chat by itself. What one can be is
 * here, and when it is its turn; the workflow engine posts them.
 */

/** What a message can have next to `{{ state.deaths }}`. Nobody typed anything, so there is no value about a person. */
export const TIMER_VALUES: readonly CommandValue[] = [
  { path: "event.uptime", label: "How long you're live", sample: "2 hours, 5 minutes" },
  { path: "event.game", label: "Your game", sample: "Minecraft" },
  { path: "event.title", label: "Your title", sample: "Building a castle" },
];

const known = new Set(TIMER_VALUES.map(({ path }) => path));

const MessageSchema = z
  .string()
  .trim()
  .min(1, "Type what the bot says.")
  .max(TIMER_LIMITS.text, `Keep it under ${TIMER_LIMITS.text} characters.`)
  // Twitch reads those as a chat command, like /ban.
  .refine((text) => !/^[/.]/.test(text), "A message can't start with / or a dot.")
  .refine((text) => templatePaths(text).every((path) => known.has(path) || stateKeyOf(path)?.root === "state"), "There's a value in it that a timer doesn't know. Remove the red one.")
  .superRefine((text, ctx) => refuseUnreadValue(text, ctx));

const { minMinutes, maxMinutes, maxChatMessages } = TIMER_LIMITS;
const TIMES = `between ${minMinutes} minutes and ${maxMinutes / 60} hours`;
const MINUTES = `Pick ${TIMES}.`;
const WHOLE_MINUTES = `Pick a whole number of minutes, ${TIMES}.`;
const CHAT = `Pick a number from 0 to ${maxChatMessages}.`;
const WHOLE_CHAT = `Pick a whole number from 0 to ${maxChatMessages}.`;

export const TimerSchema = z.object({
  name: z
    .string()
    // One space between words, so a mod who types it in chat finds it.
    .overwrite((name) => name.replace(/\s+/g, " ").trim())
    .min(1, "Give it a name.")
    .max(TIMER_LIMITS.name, `Keep the name under ${TIMER_LIMITS.name} characters.`),
  messages: z.array(MessageSchema).min(1).max(TIMER_LIMITS.messages, `A timer can have ${TIMER_LIMITS.messages} messages.`),
  // The first thing that is wrong is shown, so .int() goes last: only a number in range hears that it has to be a whole one.
  every_minutes: z.number(MINUTES).min(minMinutes, MINUTES).max(maxMinutes, MINUTES).int(WHOLE_MINUTES),
  min_chat_messages: z.number(CHAT).min(0, CHAT).max(maxChatMessages, CHAT).int(WHOLE_CHAT),
  highlight: z.boolean(),
  enabled: z.boolean(),
}) satisfies z.ZodType<ChatTimerValues>;

type Clock = Pick<ChatTimer, "enabled_at" | "last_posted_at" | "every_minutes">;

/** What its minutes count from: its last message, or when it could start, whichever is later. */
export function countsFrom(timer: Pick<Clock, "enabled_at" | "last_posted_at">, streamStartedAt: Date | null): number {
  return Math.max(Date.parse(timer.enabled_at), timer.last_posted_at === null ? 0 : Date.parse(timer.last_posted_at), streamStartedAt?.getTime() ?? 0);
}

/** From when it may say something. */
export const dueAt = (timer: Clock, streamStartedAt: Date | null): number => countsFrom(timer, streamStartedAt) + timer.every_minutes * 60_000;
