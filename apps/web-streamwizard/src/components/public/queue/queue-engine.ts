import { nameList } from "@repo/workflows/lib/names";
import { BOT, type DemoChatLine, YOU } from "@/components/public/common/demo-chat";

/**
 * A viewer queue that lives in the page. It follows the rules of the real one
 * as it starts out (`QUEUE_DEFAULTS`): four at a time, and who already played
 * goes behind who didn't. The bot says what the real one says.
 */

export const GROUP = 4;

export type DemoQueue = {
  isOpen: boolean;
  playing: readonly string[];
  /** In the order they go. */
  waiting: readonly string[];
  played: readonly string[];
  lines: readonly DemoChatLine[];
};

const COLORS = ["#a970ff", "#FF7F50", "#1E90FF", "#2ECC71", "#ff6b9d", "#f5c542"];
export const VIEWERS = ["LootLars", "PixelPia", "TurboTess", "MossyMax", "SnackSam", "NoScopeNina", "CouchKoen", "BossBente", "RetroRoos"] as const;

const say = (queue: DemoQueue, name: string, text: string): DemoQueue => {
  const who = name === BOT.name ? BOT : name === YOU.name ? YOU : { name, color: COLORS[Math.max(VIEWERS.indexOf(name as (typeof VIEWERS)[number]), 0) % COLORS.length] };
  return { ...queue, lines: [...queue.lines, { id: queue.lines.length, ...who, text }] };
};
const bot = (queue: DemoQueue, text: string) => say(queue, BOT.name, text);

/** New people first, and first come, first served among those. */
function inOrder(names: readonly string[], played: readonly string[]): string[] {
  const isNew = (name: string) => !played.includes(name);
  return [...names.filter(isNew), ...names.filter((name) => !isNew(name))];
}

export function join(before: DemoQueue, name: string): DemoQueue {
  const queue = say(before, name, "!join");
  if (!queue.isOpen) return bot(queue, "The queue is closed");
  const place = queue.waiting.indexOf(name) + 1;
  if (place > 0) return bot(queue, `@${name} is number ${place}`);
  const waiting = inOrder([...queue.waiting, name], queue.played);
  return bot({ ...queue, waiting }, `@${name} is in, number ${waiting.indexOf(name) + 1}`);
}

/** The next group is up. With nobody waiting, only who played leaves. */
export function next(queue: DemoQueue): DemoQueue {
  const playing = queue.waiting.slice(0, GROUP);
  const taken: DemoQueue = { ...queue, playing, waiting: queue.waiting.slice(GROUP), played: [...new Set([...queue.played, ...playing])] };
  return playing.length === 0 ? taken : bot(taken, `It's your turn: ${nameList(playing.map((name) => `@${name}`))}. Get ready!`);
}

export const setOpen = (queue: DemoQueue, isOpen: boolean): DemoQueue => ({ ...queue, isOpen });

/** Somebody who can type !join and see something happen: not waiting and not in the game, whoever hasn't played first. */
export function nextViewer({ waiting, playing, played }: DemoQueue): string | undefined {
  return inOrder(VIEWERS.filter((name) => !waiting.includes(name) && !playing.includes(name)), played)[0];
}

/** What a visitor finds: a game going on, and people waiting for the next one. */
export function startQueue(): DemoQueue {
  const empty: DemoQueue = { isOpen: true, playing: [], waiting: [], played: [], lines: [] };
  const first = next(VIEWERS.slice(0, GROUP).reduce(join, empty));
  return VIEWERS.slice(GROUP, GROUP + 2).reduce(join, first);
}
