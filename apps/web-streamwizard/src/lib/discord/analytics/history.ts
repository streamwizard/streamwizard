import { shortDay } from "./periods";

/** How far the bot is with the messages from before the counting started. */
export interface HistoryState {
  /** The day the counting started. Before it only messages are known: Discord doesn't keep who talked, joined or left. */
  since: string;
  /** The same as a moment. */
  sinceAt: string;
  done: number;
  /** How many channels there are to read. Null: the bot didn't look yet. */
  total: number | null;
  finished: boolean;
}

/** What to say next to a number that only counts from a day in the period on, or null when it was there the whole time. */
export const sinceIn = (history: HistoryState | null, from: string): string | null => (history && history.since > from ? shortDay(history.since) : null);

export const progressText = ({ done, total }: Pick<HistoryState, "done" | "total">): string =>
  total === null ? "This starts in a moment." : `${done} of ${total} ${total === 1 ? "channel" : "channels"} done.`;
