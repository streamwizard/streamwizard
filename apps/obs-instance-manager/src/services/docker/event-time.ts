export interface DockerEventTime {
  time?: number;
  timeNano?: number;
}

// When Docker saw it happen, in ms. A handler can run seconds later (a slow
// rest-api call, a replay after a reconnect), so compare these, not the clock.
export function dockerEventTime(event: DockerEventTime): number {
  if (event.timeNano) return Math.floor(event.timeNano / 1e6);
  if (event.time) return event.time * 1000;
  return Date.now();
}
