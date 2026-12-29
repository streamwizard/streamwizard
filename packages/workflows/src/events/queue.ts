import { nameList } from "../lib/names";
import type { NeutralEventOf } from "./types";

type Turn = {
  userId: string;
  broadcasterId: string;
  /** The same round is one event, however often it is handed in. */
  round: number;
  at: Date;
  /** In the order they show. `gameName`: when the queue asked for it. */
  players: readonly { name: string; gameName: string | null }[];
  /** How many wait after them. */
  waiting: number;
};

/** Who is up, in the texts a message can have. `max`: how long each can get. */
export function turnTexts(players: Turn["players"], max?: number) {
  return {
    names: nameList(players.map(({ name }) => name), max),
    mentions: nameList(players.map(({ name }) => `@${name}`), max),
    gameNames: nameList(players.map(({ name, gameName }) => gameName ?? name), max),
  };
}

/** The next ones were taken from the viewer queue. */
export function queueTurnEvent({ userId, broadcasterId, round, at, players, waiting }: Turn): NeutralEventOf<"queue.turn"> {
  return {
    type: "queue.turn",
    provider: "streamwizard",
    id: `queue-${userId}-${round}`,
    broadcasterId,
    occurredAt: at.toISOString(),
    data: { ...turnTexts(players), count: players.length, waiting },
  };
}
