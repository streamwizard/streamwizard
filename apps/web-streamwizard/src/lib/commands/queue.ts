import { QUEUE_VALUES, QueueSettingsSchema } from "@repo/commands/queue";
import type { QueueSettings, WaitingViewer } from "@repo/supabase/queries/commands/viewer-queue";
import type { DiscordServerChoices } from "@/lib/workflows/discord-choices";
import { numberIn, type OfferedValue, withSamples } from "./describe";

// The viewer queue in words, and how its window keeps what is typed.

export const waitsText = (count: number): string => (count === 0 ? "Nobody waits" : count === 1 ? "1 person waits" : `${count} people wait`);

export const offeredInTurn: OfferedValue[] = QUEUE_VALUES.map(({ path, label }) => ({ path, label, source: "Your queue" }));

export const turnExample = (text: string): string => withSamples(text, QUEUE_VALUES);

/** What was pressed on somebody who waits, before the server knows it. */
export type WaitingChange = { id: string; to: "top" | "out" };

export function changeWaiting(waiting: readonly WaitingViewer[], { id, to }: WaitingChange): WaitingViewer[] {
  const others = waiting.filter((viewer) => viewer.id !== id);
  const moved = to === "top" ? waiting.filter((viewer) => viewer.id === id) : [];
  return [...moved, ...others].map((viewer, index) => ({ ...viewer, place: index + 1 }));
}

/** The channels the message with the Join button can go in. `isLost`: the picked one isn't one of them any more. */
export function cardPlace(server: Pick<DiscordServerChoices, "channels" | "problem"> | undefined, picked: string) {
  const options = (server?.channels ?? []).map(({ id, name, category }) => ({ value: id, label: name, group: category ?? undefined }));
  return { options, isLost: picked !== "" && !options.some(({ value }) => value === picked) };
}

/** What stands above that list. It is about the picked channel, which isn't the one the message is in until it moved. */
export function cardLabel(postedIn: string | null, picked: string): string {
  if (postedIn === null || picked === "") return "Pick a channel";
  return picked === postedIn ? "It's in this channel" : "It's not in this channel yet";
}

/** What is typed in the window. */
export type QueueDraft = Omit<QueueSettings, "players_per_game" | "max_waiting"> & { players_per_game: string; max_waiting: string };
export type QueueErrors = Partial<Record<keyof QueueSettings, string>>;

/** Only the settings: what else is known of a queue doesn't go back. */
export const queueDraft = ({ players_per_game, max_waiting, ask_game_name, new_first, subs_first, turn_text }: QueueSettings): QueueDraft => ({
  players_per_game: String(players_per_game),
  max_waiting: String(max_waiting),
  ask_game_name,
  new_first,
  subs_first,
  turn_text,
});

/** The settings that were typed, or what is wrong with them: one thing per field. */
export function fromQueueDraft(draft: QueueDraft): { settings: QueueSettings; errors: null } | { settings: null; errors: QueueErrors } {
  const parsed = QueueSettingsSchema.safeParse({ ...draft, players_per_game: numberIn(draft.players_per_game), max_waiting: numberIn(draft.max_waiting) });
  if (parsed.success) return { settings: parsed.data, errors: null };
  const errors: QueueErrors = {};
  for (const { path, message } of parsed.error.issues) errors[path[0] as keyof QueueSettings] ??= message;
  return { settings: null, errors };
}
