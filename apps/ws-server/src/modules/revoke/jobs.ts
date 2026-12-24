import { sweepCredentials } from "./revoke";

const SWEEP_INTERVAL_MS = 60_000;

/** Once a minute: close sockets whose overlay key was reset, whose scene is
 *  gone, whose user signed out or whose ingest node may not sign in any more.
 *  One query per 100 overlays or sign-ins, and one for the nodes. */
export function startRevokeSweep(): ReturnType<typeof setInterval> {
  return setInterval(() => {
    void sweepCredentials().then((closed) => {
      if (closed > 0) console.log(`[revoke] sweep closed ${closed} stale socket(s)`);
    });
  }, SWEEP_INTERVAL_MS);
}
