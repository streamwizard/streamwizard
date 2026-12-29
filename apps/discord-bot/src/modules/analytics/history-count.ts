import type { Message } from "discord.js";
import type { HistoryQuarter } from "@repo/supabase/queries/discord/servers/analytics-history";
import { countsAsMessage, EMOJI_MAX, traitsOf } from "./traits";

// Old messages, added up per quarter of an hour. Nothing else of them is kept:
// not who wrote them, and not what they say.

const QUARTER_MS = 15 * 60_000;

type Quarter = Omit<HistoryQuarter, "at" | "emoji"> & { emoji: Map<string, number> };

export interface HistoryCounter {
  add(message: Message, inThread: boolean): void;
  quarters(): HistoryQuarter[];
}

export function createHistoryCounter(): HistoryCounter {
  const quarters = new Map<number, Quarter>();

  const quarterOf = (at: number): Quarter => {
    const start = at - (at % QUARTER_MS);
    const known = quarters.get(start);
    if (known) return known;
    const fresh: Quarter = { messages: 0, reactions: 0, replies: 0, files: 0, thread_messages: 0, emoji: new Map() };
    quarters.set(start, fresh);
    return fresh;
  };

  /** Discord says how many there are and not when they came, so they count when the message was written. */
  function addReactions(message: Message): void {
    for (const { count, me, emoji } of message.reactions.cache.values()) {
      const times = count - (me ? 1 : 0);
      if (times <= 0) continue;
      const quarter = quarterOf(message.createdTimestamp);
      quarter.reactions += times;
      const written = emoji.name ? emoji.toString() : "";
      if (written && written.length <= EMOJI_MAX) quarter.emoji.set(written, (quarter.emoji.get(written) ?? 0) + times);
    }
  }

  return {
    add(message, inThread) {
      addReactions(message);
      if (!countsAsMessage(message)) return;
      const quarter = quarterOf(message.createdTimestamp);
      quarter.messages++;
      for (const trait of traitsOf(message, inThread)) quarter[trait]++;
    },
    quarters: () =>
      [...quarters].map(([start, { emoji, ...numbers }]) => ({
        at: new Date(start).toISOString(),
        ...numbers,
        emoji: [...emoji].map(([name, times]) => ({ emoji: name, times })),
      })),
  };
}
