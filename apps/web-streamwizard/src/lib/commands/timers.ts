import { dueAt, TIMER_VALUES, TimerSchema } from "@repo/commands/timers";
import type { ChatTimer, ChatTimerValues } from "@repo/supabase/queries/commands/chat-timers";
import type { KnownValues } from "@repo/workflows/definition/saved-values";
import { type OfferedValue, offeredChannelValues, withSamples } from "./describe";

// A timer in words, and how its window keeps what is typed.

/** "15 minutes", "2 hours", "1 hour and 30 minutes". */
export function minutesText(minutes: number): string {
  const part = (count: number, unit: string) => (count > 0 ? `${count} ${unit}${count === 1 ? "" : "s"}` : "");
  return [part(Math.floor(minutes / 60), "hour"), part(minutes % 60, "minute")].filter(Boolean).join(" and ");
}

export type TimerStatus = { text: string; isProblem: boolean };

/** What a timer does now, so nobody has to guess why it is quiet. Null when it is off: the switch says that. `stream` null: not live. */
export function timerStatus(timer: ChatTimer, stream: { startedAt: Date | null } | null, now: number): TimerStatus | null {
  if (!timer.enabled) return null;
  if (timer.problem) return { text: timer.problem, isProblem: true };
  const says = (text: string) => ({ text, isProblem: false });
  if (!stream) return says("Starts when you're live");
  if (timer.messages_missing) return says(`Waits for ${timer.messages_missing} more chat message${timer.messages_missing === 1 ? "" : "s"}`);
  const minutes = Math.ceil((dueAt(timer, stream.startedAt) - now) / 60_000);
  if (minutes <= 0) return says("Up next");
  // Hours are close enough when it is far away.
  return says(`Next in about ${minutesText(minutes < 90 ? minutes : Math.round(minutes / 60) * 60)}`);
}

export const offeredInTimer = (channel: KnownValues["channel"]): OfferedValue[] => [
  ...TIMER_VALUES.map(({ path, label }) => ({ path, label, source: "Your stream" })),
  ...offeredChannelValues(channel),
];

/** A message with example values in it. */
export const timerExample = (message: string): string => withSamples(message, TIMER_VALUES);

/** What is typed in the window. `key`: a message keeps its box when the one above it goes. */
export type TimerDraft = Pick<ChatTimerValues, "name" | "highlight" | "enabled"> & { messages: { key: number; text: string }[]; everyMinutes: string; minChatMessages: string };

export function timerDraft(timer: ChatTimerValues | null): TimerDraft {
  const { name, messages, every_minutes, min_chat_messages, highlight, enabled } = timer ?? { name: "", messages: [""], every_minutes: 15, min_chat_messages: 5, highlight: false, enabled: true };
  return { name, highlight, enabled, messages: messages.map((text, key) => ({ key, text })), everyMinutes: String(every_minutes), minChatMessages: String(min_chat_messages) };
}

/** `messages` has the key of the message that is wrong. */
export type TimerErrors = { name?: string; every_minutes?: string; min_chat_messages?: string; messages?: { key: number; text: string } };

const numberIn = (typed: string): number => (typed.trim() === "" ? Number.NaN : Number(typed));

/** The timer that was typed, or what is wrong with it: one thing per field. */
export function fromTimerDraft({ messages, everyMinutes, minChatMessages, ...rest }: TimerDraft): { timer: ChatTimerValues; errors: null } | { timer: null; errors: TimerErrors } {
  const parsed = TimerSchema.safeParse({ ...rest, messages: messages.map(({ text }) => text), every_minutes: numberIn(everyMinutes), min_chat_messages: numberIn(minChatMessages) });
  if (parsed.success) return { timer: parsed.data, errors: null };
  const errors: TimerErrors = {};
  for (const { path, message } of parsed.error.issues) {
    const [field, index] = path;
    if (field === "messages") errors.messages ??= { key: messages[Number(index ?? 0)]?.key ?? 0, text: message };
    else if (field === "name" || field === "every_minutes" || field === "min_chat_messages") errors[field] ??= message;
  }
  return { timer: null, errors };
}
