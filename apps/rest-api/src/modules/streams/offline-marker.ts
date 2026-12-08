import { redisSend, sharedRedisEnabled } from "@/lib/redis";

// When each broadcaster last sent stream.offline. stream.online can spend a
// couple of minutes waiting for Helix to list the stream; if the stream ends
// in that window, offline has already marked the channel not live and online
// must not flip it back. Kept in this process and, with shared Redis, in
// `offline:<broadcaster>` too, since offline can land on another replica.
const lastOfflineAt = new Map<string, number>();

/** Longer than stream.online ever waits on Helix. */
const SHARED_TTL_MS = 10 * 60 * 1000;

export function markStreamOffline(broadcasterId: string): void {
  const now = Date.now();
  lastOfflineAt.set(broadcasterId, now);
  if (sharedRedisEnabled()) {
    redisSend("SET", [`offline:${broadcasterId}`, String(now), "PX", String(SHARED_TTL_MS)]).catch(() => {});
  }
}

export async function wentOfflineSince(broadcasterId: string, since: number): Promise<boolean> {
  if ((lastOfflineAt.get(broadcasterId) ?? 0) >= since) return true;
  if (!sharedRedisEnabled()) return false;
  try {
    return Number((await redisSend("GET", [`offline:${broadcasterId}`])) ?? 0) >= since;
  } catch {
    return false;
  }
}
