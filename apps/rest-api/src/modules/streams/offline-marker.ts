// When each broadcaster last sent stream.offline, in this process. stream.online
// can spend a couple of minutes waiting for Helix to list the stream; if the
// stream ends in that window, offline has already marked the channel not live
// and online must not flip it back. Holds the time of the event itself, so an
// offline that is delivered late doesn't count against the next stream.
const lastOfflineAt = new Map<string, number>();

export function markStreamOffline(broadcasterId: string, happenedBy: Date): void {
  lastOfflineAt.set(broadcasterId, Math.max(lastOfflineAt.get(broadcasterId) ?? 0, happenedBy.getTime()));
}

export function wentOfflineSince(broadcasterId: string, since: Date): boolean {
  return (lastOfflineAt.get(broadcasterId) ?? 0) >= since.getTime();
}
