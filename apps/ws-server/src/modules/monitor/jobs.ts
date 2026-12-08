import { broadcastSnapshot } from "./broadcast";

const SNAPSHOT_INTERVAL_MS = 5_000;

/** Send a room snapshot to connected monitors every 5 s.
 *  shortcut: per replica, a monitor sees only the rooms on its own replica; merge snapshots over the cluster bus when ops needs the full view. */
export function startMonitorSnapshots(): ReturnType<typeof setInterval> {
  return setInterval(broadcastSnapshot, SNAPSHOT_INTERVAL_MS);
}
