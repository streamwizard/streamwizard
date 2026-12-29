import { TtlCache } from "@repo/ttl-cache";

// One person pressing over and over. Discord takes only about one role change
// a second in a server, and they are all in one line.

/** A second press this soon is the same double click, not a change of mind. */
const DOUBLE_PRESS_MS = 3_000;
const WINDOW_MS = 60_000;
const MAX_IN_WINDOW = 12;

const working = new Set<string>();
const justDone = new TtlCache<true>({ ttlMs: DOUBLE_PRESS_MS, maxEntries: 20_000 });
const counted = new TtlCache<{ presses: number }>({ ttlMs: WINDOW_MS, maxEntries: 20_000 });

export interface Press {
  guildId: string;
  userId: string;
  /** What a double click is on. Null for a choice in a dropdown: a second one right after it is a change of mind. */
  roleId: string | null;
}

/**
 * Starts a press, unless the last one on this role isn't over yet ("double")
 * or this person pressed a lot in the last minute ("too_many"). Call the
 * function you get when the press is over.
 */
export function startPress({ guildId, userId, roleId }: Press): "double" | "too_many" | (() => void) {
  const person = `${guildId}:${userId}`;
  const key = roleId && `${person}:${roleId}`;
  if (key && (working.has(key) || justDone.get(key))) return "double";

  const window = counted.get(person) ?? { presses: 0 };
  if (window.presses >= MAX_IN_WINDOW) return "too_many";
  if (window.presses === 0) counted.set(person, window);
  window.presses++;

  if (!key) return () => {};
  working.add(key);
  return () => {
    working.delete(key);
    justDone.set(key, true);
  };
}

/** For tests. */
export function resetPresses(): void {
  working.clear();
  justDone.clear();
  counted.clear();
}
