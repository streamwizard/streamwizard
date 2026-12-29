/** The viewer queue: the database has the same limits and start values (migration viewer_queue). */
export const QUEUE_LIMITS = { playersPerGame: 50, waiting: 500, gameName: 50, turnText: 500 } as const;

/** How a queue works before the streamer changes anything. */
export const QUEUE_DEFAULTS = {
  players_per_game: 4,
  max_waiting: 50,
  ask_game_name: false,
  new_first: true,
  subs_first: false,
  turn_text: "It's your turn: {{ event.names }}. Get ready!",
};

/** What an overlay shows of a queue. An overlay link can end up anywhere, so there are only names and numbers in it. */
export type OverlayQueue = {
  open: boolean;
  /** Who plays now. */
  playing: string[];
  /** Who plays after them, the first one first: no more than `OVERLAY_QUEUE_NEXT`. */
  next: string[];
  /** How many wait, with the ones in `next`. */
  waiting: number;
  /** What viewers type in Twitch chat to join. Null when that command is off there. */
  join: string | null;
};

export const OVERLAY_QUEUE_NEXT = 10;
