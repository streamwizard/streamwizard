import { supabase } from "@repo/supabase";
import { getInviteCodeOf } from "@repo/supabase/queries/discord/servers/invites";
import { TtlCache } from "@repo/ttl-cache";
import type { DecidedJoin } from "./ledger";

// Which link one new member came in with, for whoever has to act on it. The
// tracker says it here as soon as it knows, mostly within seconds.

/** One join of somebody: who comes back later can have used another link. */
export interface Arrival {
  guildId: string;
  discordUserId: string;
  joinedAt: Date;
}

/** The tracker has an answer for everybody within a minute. After this only the database can know more. */
const DECIDED_WITHIN_MS = 75_000;

interface Answer {
  /** Null: nobody knows which link it was. */
  code: string | null;
}

const answers = new TtlCache<Answer>({ ttlMs: 5 * 60_000 });
const waiting = new Map<string, Set<(answer: Answer) => void>>();

const keyOf = ({ guildId, discordUserId, joinedAt }: Arrival): string => `${guildId}:${discordUserId}:${joinedAt.getTime()}`;

/** The tracker worked out which link somebody came in with, or gave up on it. */
export function linkDecided(guildId: string, { discordUserId, joinedAt, code }: DecidedJoin): void {
  const key = keyOf({ guildId, discordUserId, joinedAt });
  answers.set(key, { code });
  for (const tell of waiting.get(key) ?? []) tell({ code });
}

/** Null when there was no answer in time. */
async function nextAnswer(key: string, waitMs: number): Promise<Answer | null> {
  if (waitMs <= 0) return null;
  const { promise, resolve } = Promise.withResolvers<Answer | null>();
  const others = waiting.get(key) ?? new Set();
  waiting.set(key, others.add(resolve));
  const timer = setTimeout(() => resolve(null), waitMs);
  try {
    return await promise;
  } finally {
    clearTimeout(timer);
    others.delete(resolve);
    if (others.size === 0) waiting.delete(key);
  }
}

/**
 * The code of the link they came in with. Null when nobody knows it, or not
 * within `waitMs`. Only waits for somebody who just joined: of the others it is
 * saved, also when the bot restarted since. Throws when that can't be read.
 */
export async function inviteCodeOf(arrival: Arrival, waitMs: number): Promise<string | null> {
  const key = keyOf(arrival);
  const stillComing = arrival.joinedAt.getTime() + DECIDED_WITHIN_MS - Date.now();
  const answer = answers.get(key) ?? (await nextAnswer(key, Math.min(waitMs, stillComing)));
  return answer ? answer.code : ((await getInviteCodeOf(supabase, arrival)) ?? null);
}
